# Claude Desktop (Linux beta) on a virtual display, so cloud scheduled tasks can use
# "this computer" (the device bridge) on the NAS. Viewed only occasionally over VNC.
FROM debian:bookworm-slim

ARG PUID=1026
ARG PGID=100
# Your own stdio -> HTTP relay (github.com/ojaisnielsen/mcp-stdio-bridge): pin a tag or commit.
ARG MCP_BRIDGE_REF=v0.1.0

ENV DEBIAN_FRONTEND=noninteractive \
    LANG=C.UTF-8 \
    TERM=xterm-256color

# Display, VNC, D-Bus + keyring, supervisor, Node (for mcp-stdio-bridge)
RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      ca-certificates curl gnupg jq procps tini tzdata git \
      xvfb openbox x11vnc novnc websockify x11-utils \
      dbus dbus-x11 gnome-keyring libsecret-1-0 \
      fonts-dejavu fonts-noto-color-emoji \
      supervisor xdg-utils nodejs npm \
 && rm -rf /var/lib/apt/lists/*

# Claude Desktop from Anthropic's signed apt repo (same key as Claude Code).
# --no-install-recommends skips QEMU: Cowork needs KVM, which a container doesn't have.
RUN curl -fsSLo /usr/share/keyrings/claude-desktop-archive-keyring.asc \
      https://downloads.claude.ai/claude-desktop/key.asc \
 && gpg --show-keys --with-colons /usr/share/keyrings/claude-desktop-archive-keyring.asc \
      | grep -q '31DDDE24DDFAB679F42D7BD2BAA929FF1A7ECACE' \
 && echo "deb [arch=amd64,arm64 signed-by=/usr/share/keyrings/claude-desktop-archive-keyring.asc] https://downloads.claude.ai/claude-desktop/apt/stable stable main" \
      > /etc/apt/sources.list.d/claude-desktop.list \
 && apt-get update \
 && apt-get install -y --no-install-recommends claude-desktop \
 && rm -rf /var/lib/apt/lists/* /root/.gnupg

# stdio -> HTTP bridge so the app can use MCP servers on the "mcp" network
RUN npm install -g "github:ojaisnielsen/mcp-stdio-bridge#${MCP_BRIDGE_REF}" \
 && npm cache clean --force \
 && command -v mcp-stdio-bridge

# Same user name and home as on EC2, so task prompts' /home/ubuntu/... paths still work
RUN (getent group "${PGID}" >/dev/null || groupadd -g "${PGID}" ubuntu) \
 && useradd -m -u "${PUID}" -g "${PGID}" -s /bin/bash ubuntu

# Xvfb running as a normal user needs this socket dir to exist (root-owned, sticky)
RUN mkdir -p /tmp/.X11-unix && chmod 1777 /tmp/.X11-unix

COPY entrypoint.sh supervisord.conf /opt/claude-desktop/
RUN sed -i 's/\r$//' /opt/claude-desktop/* && chmod 0755 /opt/claude-desktop/entrypoint.sh

USER ubuntu
ENV HOME=/home/ubuntu \
    DISPLAY=:1 \
    XDG_RUNTIME_DIR=/tmp/runtime-ubuntu
WORKDIR /home/ubuntu

EXPOSE 5900 6080
ENTRYPOINT ["/usr/bin/tini", "-g", "--", "/opt/claude-desktop/entrypoint.sh"]
