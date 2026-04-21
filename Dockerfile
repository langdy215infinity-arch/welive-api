FROM node:20-slim

# Install Python3 + venv + ffmpeg
RUN apt-get update && \
    apt-get install -y python3 python3-venv python3-pip ffmpeg ca-certificates && \
    rm -rf /var/lib/apt/lists/*

# Create virtual environment
RUN python3 -m venv /opt/venv

# Activate venv and install Python packages there
RUN /opt/venv/bin/pip install --upgrade pip
RUN /opt/venv/bin/pip install yt-dlp

# ✅ Tell yt-dlp to use Node.js as JS runtime
RUN mkdir -p /root/.config/yt-dlp && \
    echo "--js-runtimes node" > /root/.config/yt-dlp/config

# Node app
WORKDIR /app
COPY package*.json ./
RUN npm install
COPY . .
RUN npm run build

# Make sure Node uses the venv binaries
ENV PATH="/opt/venv/bin:$PATH"

EXPOSE 3000
CMD ["npm", "start"]
