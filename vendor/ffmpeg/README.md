# Bundled FFmpeg tools

- `ffmpeg.exe`: FFmpeg 6.1.1 static Windows x64 build obtained from `ffmpeg-static@5.3.0`.
- `ffprobe.exe`: FFprobe 4.0.2 static Windows x64 build obtained from `ffprobe-static@3.1.0`.
- `LICENSE-GPL-3.0.txt`: GPL license distributed with the FFmpeg binary.
- `FFMPEG-BUILD-README.txt`: upstream build information distributed with the FFmpeg binary.

These executables are copied into `resources/ffmpeg` by electron-builder. They are not loaded into the renderer process.
