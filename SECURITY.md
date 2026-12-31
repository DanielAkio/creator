# Política de Segurança

## Reporte de Vulnerabilidades

Se você encontrar uma vulnerabilidade de segurança neste projeto, **não abra uma issue pública**. Reporte de forma privada utilizando o recurso **Security Advisories** do repositório no GitHub (ou entrando em contato diretamente com o mantenedor).

Inclua, sempre que possível:
- Descrição clara do problema e impacto estimado;
- Passos para reproduzir;
- Versão/commit afetado.

## Modelo de Segurança

- **Credenciais e tokens locais:** `client_secret.json`, `youtube_token.json`, `drive_token.json`, `sync_state.json` e `config.json` são armazenados apenas localmente em `%APPDATA%\CreatorConsole\` e nunca são enviados para repositórios ou servidores de terceiros.
- **Google OAuth 2.0:**
  - Fluxos independentes para YouTube (`youtube.upload`, `youtube`) e Google Drive (`drive.appdata`), garantindo compatibilidade com Contas de Marca.
  - Ao desconectar uma conta no app, o token é revogado no endpoint oficial `https://oauth2.googleapis.com/revoke` antes de ser apagado localmente.
- **Sincronização na nuvem (opcional):** quando o usuário conecta o Google Drive, o `config.json` (incluindo a `gemini_api_key`) e os assets de `series_covers/` e `face_refs/` são sincronizados exclusivamente na pasta oculta `appDataFolder` da própria conta Google do usuário. Tokens OAuth e `client_secret.json` **nunca** são enviados ao Drive.
- **Hardening Tauri / IPC:**
  - Content Security Policy (CSP) estrita habilitada em `src-tauri/tauri.conf.json`.
  - Escopo do `assetProtocol` restrito dinamicamente aos diretórios de mídia/assets necessários (nunca à raiz `%APPDATA%\CreatorConsole\`).
  - Abertura de URLs e arquivos feita via `tauri-plugin-opener` (sem `cmd /C start`), com allowlist de domínios HTTPS e bloqueio de executáveis/scripts.
  - Comandos IPC de leitura/escrita/cópia/exclusão validam extensões, bloqueiam path traversal (`..`) e isolam a pasta de credenciais.
  - Downloads de capa via URL exigem HTTPS em IPs públicos (mitigação de SSRF), limite de 15 MB e validação de magic bytes.
