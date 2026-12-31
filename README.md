# Creator Console — YouTube Gameplay Studio

Aplicativo desktop poliglota (**Tauri 2 / Rust + React / TypeScript / Tailwind + Python GPU AI Worker + FFmpeg**) focado em produtividade para canais de gameplay no YouTube.

## Arquitetura
- **Frontend (`src/`)**: React 19 + TypeScript + Tailwind CSS 4 + Vite
- **Desktop Core & Mídia (`src-tauri/`)**: Rust + Tauri 2.13 (diálogos nativos, persistência portátil em `%APPDATA%\CreatorConsole\config.json`, FFmpeg/FFprobe, `tauri-plugin-opener` e bridge NDJSON)
- **Motor de IA & Google APIs (`ai_worker/`)**: Python 3.13 (`uv`) com `Qwen3-ASR 1.7B` (revisão fixada, GPU/CPU automático) + `Silero VAD`, SDK oficial `google-genai` e login Google independente (**YouTube Data API v3** + **Google Drive API `drive.appdata`**)

## Como rodar (Modo Desenvolvimento)
```powershell
pnpm tauri dev
```

## Configuração do Google Cloud (`client_secret.json`)

Cada usuário deve gerar suas próprias credenciais OAuth 2.0 (gratuitas) no Google Cloud Console:

1. Acesse o [Google Cloud Console](https://console.cloud.google.com/) e crie um projeto.
2. Em **APIs e Serviços → Biblioteca**, ative:
   - **YouTube Data API v3** (para upload de vídeos, thumbnails, playlists e estimativa de episódio);
   - **Google Drive API** (opcional — apenas se quiser sincronizar configurações na nuvem via `appDataFolder`).
3. Em **Tela de permissão OAuth**, configure como *Externo* (modo *Testando* adicionando seu próprio e-mail em usuários de teste).
4. Em **Credenciais → Criar credenciais → ID do cliente OAuth**, escolha **App para computador (Desktop app)**.
5. Baixe o arquivo JSON gerado e importe-o dentro do Creator Console em **Configurações → Conta Google**.

## Segurança e Privacidade

- **Credenciais locais:** `config.json`, `youtube_client_secret.json`, `youtube_token.json`, `drive_token.json` e `sync_state.json` ficam armazenados localmente em `%APPDATA%\CreatorConsole\`.
- **Escopos OAuth:**
  - **YouTube:** `youtube.upload` e `youtube` (necessários para enviar vídeos como privados, definir thumbnails, listar/criar playlists e adicionar vídeos às playlists, inclusive em Contas de Marca).
  - **Google Drive (opcional):** `drive.appdata` (acesso exclusivo à pasta oculta do próprio app no seu Google Drive, sem acesso aos seus demais arquivos).
- **Sincronização na nuvem (opcional):** ao conectar o Google Drive, o app sincroniza `config.json` (incluindo sua `gemini_api_key`, séries, prompts e configurações) e as pastas `series_covers/` e `face_refs/`. Os arquivos `youtube_client_secret.json`, `youtube_token.json`, `drive_token.json` e `sync_state.json` **nunca** são enviados para a nuvem.
- **Revogação ao desconectar:** ao desconectar o YouTube ou o Google Drive nas configurações, o app tenta revogar o token no endpoint oficial do Google (`https://oauth2.googleapis.com/revoke`) antes de remover o arquivo local.
- **Observação:** credenciais locais são salvas em JSON plano no perfil do usuário do Windows; mantenha seu sistema protegido e nunca versione arquivos de configuração ou tokens.

Consulte também o arquivo [SECURITY.md](SECURITY.md).

## Testes Automatizados
```powershell
# Python AI Worker
cd ai_worker; uv run pytest -v

# Rust Backend
cd src-tauri; cargo test

# Frontend TypeScript + Vite
pnpm build
```

## Licença
Distribuído sob a licença [MIT](LICENSE).
