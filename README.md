# Creator Console — YouTube Gameplay Studio

Aplicativo desktop poliglota (**Tauri 2 / Rust + React / TypeScript / Tailwind + Python GPU AI Worker + FFmpeg**) focado em métricas e produtividade para canais de gameplay no YouTube.

## Arquitetura
- **Frontend (`src/`)**: React 19 + TypeScript + Tailwind CSS 4 + Vite
- **Desktop Core & Mídia (`src-tauri/`)**: Rust + Tauri 2.13 (diálogos nativos, persistência portátil em `%APPDATA%\CreatorConsole\config.json`, FFmpeg/FFprobe e bridge NDJSON)
- **Motor de IA & Google APIs (`ai_worker/`)**: Python 3.13 (`uv`) com `Qwen3-ASR 1.7B` (GPU/CPU automático) + `Silero VAD`, SDK oficial `google-genai` e login Google unificado (**YouTube Data API v3** + **Google Drive API `drive.appdata`** para sincronizar séries, capas, referências de rosto, prompts, configurações e `gemini_api_key`)

## Como rodar (Modo Desenvolvimento)
```powershell
pnpm tauri dev
```

## Testes Automatizados
```powershell
# Python AI Worker
cd ai_worker; uv run pytest -v

# Rust Backend
cd src-tauri; cargo test

# Frontend TypeScript + Vite
pnpm build
```
