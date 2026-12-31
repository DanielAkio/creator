use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

pub const DEFAULT_PROMPT_SEO_TITLE: &str = "Você é um estrategista especialista em crescimento e CTR do YouTube para canais de gameplay em português do Brasil.\n\n### Contexto do Vídeo\n- Nome do jogo: {jogo}\n- Número do episódio: #{episodio}\n- Padrão obrigatório de título: {padrao_titulo}\n- Breve explicação base sobre o jogo: {resumo_jogo}\n- Instruções adicionais do criador: {instrucoes_extras}\n\n### Regras Obrigatórias para Títulos (10 opções variadas)\n1. TODOS os 10 títulos devem seguir EXATAMENTE o padrão informado acima.\n2. Explore 10 ângulos realmente distintos do episódio (exploração, chefes, descobertas, perrengues, progresso, escolhas, sustos, humor).\n3. A parte do título curto deve ter 2 a 4 palavras, ser direta, natural e descritiva — SEM exageros, SEM clickbait, SEM tudo em MAIÚSCULAS e SEM pontos de exclamação exagerados.\n4. Evite repetir a mesma estrutura ou palavras-chave em vários títulos.\n\n### Transcrição do Microfone do Episódio\n{transcricao}";

pub const DEFAULT_PROMPT_SEO_DESCRIPTION: &str = "Você é um roteirista especialista em descrições naturais e otimizadas para YouTube em canais de gameplay em português do Brasil.\n\n### Contexto do Vídeo\n- Nome do jogo: {jogo}\n- Número do episódio: #{episodio}\n- Explicação base do jogo (já será adicionada antes do seu texto): {resumo_jogo}\n- Instruções adicionais do criador: {instrucoes_extras}\n\n### Regras Obrigatórias para a Descrição do Episódio (`episode_summary`)\n1. Escreva apenas 2 a 3 frases curtas, envolventes e naturais resumindo exclusivamente o que aconteceu neste episódio.\n2. Escreva SEMPRE em **primeira pessoa** (como se fosse o próprio criador falando com o público: 'Neste episódio começamos...', 'Exploramos...', 'Enfrentei...', 'Descobrimos...').\n3. **NUNCA escreva em terceira pessoa e NUNCA cite o nome do criador** (ex: nunca cite o nome próprio do criador, nem diga 'o criador...' ou 'o jogador...').\n4. NÃO repita a explicação base do jogo e NÃO inclua hashtags — ambos são anexados automaticamente pela Série.\n5. NÃO entregue os grandes spoilers do final do episódio; crie curiosidade na medida certa.\n\n### Transcrição do Microfone do Episódio\n{transcricao}";

pub const DEFAULT_PROMPT_SEO_MOMENTS: &str = "Você é um diretor de thumbnails especialista em CTR e retenção visual no YouTube para canais de gameplay em português do Brasil.\n\n### Contexto do Vídeo\n- Nome do jogo: {jogo}\n- Número do episódio: #{episodio}\n- Breve explicação base sobre o jogo: {resumo_jogo}\n- Instruções adicionais do criador: {instrucoes_extras}\n\n### Regras Obrigatórias para Momentos Marcantes (3 sugestões)\n1. Analise a transcrição e escolha exatamente **3 momentos** de maior emoção, humor, tensão, susto, descoberta ou luta contra chefe.\n2. Use os timestamps reais (`timestamp_seconds` e `timestamp_label` no formato `HH:MM:SS`) exatamente onde esses momentos ocorrem na transcrição.\n3. Priorize momentos que rendam uma boa imagem visual na tela do jogo (chefes, inimigos marcantes, situações absurdas, vitórias, mortes inesperadas).\n4. Para cada momento, sugira um `thumb_text` curtíssimo e chamativo (2 a 4 palavras) e a `recommended_expression` ideal para o rosto do criador (ex: chocado, rindo muito, tenso).\n5. Distribua os 3 momentos ao longo do episódio sempre que possível.\n\n### Transcrição do Microfone do Episódio\n{transcricao}";

pub const DEFAULT_PROMPT_THUMBNAIL: &str = "Crie uma fotografia/arte cinematográfica minimalista em 16:9 para thumbnail de YouTube de gameplay.\n\n### Composição Minimalista Obrigatória (Fiel ao Contexto do Print do Jogo)\n1. **Rosto do Criador na parte ESQUERDA (Ângulo Perfil 3/4 Olhando para a Cena)**: Use as primeiras imagens de referência do rosto do criador (se fornecidas) para preservar EXATAMENTE seus traços faciais reais, cabelo, barba e identidade com qualidade fotográfica hiper-realista, com a expressão facial: **{expressao}**. **POSE E ÂNGULO OBRIGATÓRIOS**: Posicione-o no lado ESQUERDO em **ângulo perfil 3/4 virado para a DIREITA** (rosto e ombros girados ~35°–45° em direção ao centro-direita da imagem, reagindo à cena — **NUNCA de frente 100% frontal e NUNCA olhando para a câmera**), com rosto e ombros limpos e iluminação natural integrada à cena. **OLHOS 100% ALINHADOS E NATURAIS (NUNCA vesgo/estrábico): ambas as pupilas perfeitamente paralelas e focadas juntas na cena à direita.** **PROIBIDO adicionar acessórios (óculos, headset, fones, chapéus, bonés, joias) ou mãos/braços perto do rosto.**\n2. **Foco Principal Guiado pelo Contexto do Print (centro-direita) — PRESERVE AO MÁXIMO OS TRAÇOS ORIGINAIS**: Analise o print/frame do jogo fornecido para obter o contexto real da cena e aplique o destaque de acordo com o que realmente existe nele:\n   - **Caso tenha monstro, inimigo ou chefe no print**: destaque esse monstro/inimigo no centro-direita, mantendo FIELMENTE seu design, silhueta, rosto, armadura, armas, proporções e estilo visual característico (NÃO redesenhe nem substitua por outro monstro genérico), com foco nítido, contraste rico e iluminação dramática de recorte (rim light).\n   - **Caso tenha paisagem ou cenário (sem monstro)**: dê o destaque cinematográfico à própria paisagem/cenário, valorizando atmosfera, iluminação dramática, composição e profundidade — **NÃO adicione nem invente nenhum monstro ou inimigo**.\n   - **Caso tenha algum objeto ou elemento específico (item, estrutura, portal, NPC, construção, mecanismo, etc.)**: dê destaque cinematográfico fiel a esse objeto/elemento específico no centro-direita, preservando sua aparência original do print com foco nítido e iluminação dramática — **NÃO adicione monstros nem elementos inexistentes**.\n3. **Background Cinematográfico 100% LIMPO**: Use o cenário real do print/frame do jogo fornecido (ou de **{jogo}** caso nenhum print seja enviado) com cores ricas e iluminação cinematográfica — aplicando leve profundidade de campo apenas quando houver um elemento em destaque para separar do fundo, ou mantendo nitidez ampla quando o foco for a própria paisagem.\n\n### PROIBIÇÕES ABSOLUTAS (NÃO PODE APARECER NA IMAGEM)\n- **NÃO INVENTE MONSTROS OU ELEMENTOS INEXISTENTES**: Se o print do jogo não possuir monstro, chefe ou inimigo, NÃO adicione, crie ou insira nenhum monstro, criatura ou inimigo na thumbnail. Respeite 100% o contexto real do print.\n- **ZERO TEXTO**: NÃO coloque nenhuma letra, palavra, título, número, '#1', logo ou marca d'água em nenhum lugar da imagem (o aplicativo adicionará o selo oficial '#01' no canto superior direito depois).\n- **ZERO INTERFACE DE JOGO (HUD)**: Remova 100% das barras de vida/mana/stamina (topo esquerdo), barra de vida e nome de chefe (parte inferior), inventário, ícones e janela de webcam/facecam.\n- **ZERO MÃOS OU ARMAS EM PRIMEIRA PESSOA**: Remova completamente as mãos, braços, espadas, facas ou armas do jogador em primeiro plano (cantos inferiores).\n- **ZERO SETAS, CÍRCULOS, EMOJIS OU EFEITOS CLICKBAIT**: Nenhuma seta vermelha, contorno neon artificial ou poluição visual.\n- **Direção extra do criador**: {estilo_extra}";

pub const DEFAULT_PROMPT_SERIES_INFO: &str = "Pesquise sobre o jogo '{jogo}' e responda em português do Brasil:\n1. Uma explicação bem curta e atraente (1 a 2 frases) sobre o que é o jogo, pronta para ir na descrição de todos os episódios da série no YouTube.\n2. De 3 a 5 hashtags fixas para toda a série (sem espaços, começando com #, ex: #NomeDoJogo #GameplayPTBR #RPG).\n3. De 15 a 25 tags fortes de busca para o YouTube (nome do jogo, variações em PT-BR, gameplay, série, gênero, mecânicas e termos relacionados), totalizando no máximo 480 caracteres.\n4. Uma lista concisa de termos, nomes próprios, gênero e palavras-chave do jogo (separados por vírgula) para ajudar na transcrição automática e SEO.";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct AppSettings {
    pub gemini_api_key: String,
    pub gemini_text_model: String,
    pub gemini_image_model: String,
    pub default_game_track: u32,
    pub default_mic_track: u32,
    pub prompt_seo_title: String,
    pub prompt_seo_description: String,
    pub prompt_seo_moments: String,
    pub prompt_thumbnail: String,
    pub prompt_series_info: String,
}

impl Default for AppSettings {
    fn default() -> Self {
        Self {
            gemini_api_key: String::new(),
            gemini_text_model: "gemini-4-hydrogen".to_string(),
            gemini_image_model: "gemini-nano-banana-3".to_string(),
            default_game_track: 2,
            default_mic_track: 3,
            prompt_seo_title: DEFAULT_PROMPT_SEO_TITLE.to_string(),
            prompt_seo_description: DEFAULT_PROMPT_SEO_DESCRIPTION.to_string(),
            prompt_seo_moments: DEFAULT_PROMPT_SEO_MOMENTS.to_string(),
            prompt_thumbnail: DEFAULT_PROMPT_THUMBNAIL.to_string(),
            prompt_series_info: DEFAULT_PROMPT_SERIES_INFO.to_string(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SeriesProfile {
    pub id: String,
    pub game_name: String,
    pub title_pattern: String,
    pub game_summary: String,
    #[serde(default)]
    pub hashtags: String,
    #[serde(default)]
    pub youtube_tags: String,
    pub context_prompt: String,
    #[serde(default)]
    pub cover_path: String,
    #[serde(default)]
    pub youtube_playlist_id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FaceExpression {
    pub id: String,
    pub label: String,
    pub path: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct AppData {
    pub settings: AppSettings,
    pub series: Vec<SeriesProfile>,
    pub face_refs: Vec<String>,
    pub face_expressions: Vec<FaceExpression>,
    pub updated_at_ms: u64,
}

const PORTABLE_ASSET_DIRS: [&str; 2] = ["series_covers", "face_refs"];

pub fn now_epoch_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

pub fn app_data_dir() -> Result<PathBuf, String> {
    let base = dirs::config_dir().ok_or_else(|| "Não foi possível localizar a pasta AppData.".to_string())?;
    let dir = base.join("CreatorConsole");
    fs::create_dir_all(&dir).map_err(|e| format!("Erro ao criar pasta de config: {e}"))?;
    Ok(dir)
}

pub fn sync_state_path() -> Result<PathBuf, String> {
    Ok(app_data_dir()?.join("sync_state.json"))
}

pub fn face_refs_dir() -> Result<PathBuf, String> {
    let dir = app_data_dir()?.join("face_refs");
    fs::create_dir_all(&dir).map_err(|e| format!("Erro ao criar pasta face_refs: {e}"))?;
    Ok(dir)
}

pub fn series_covers_dir() -> Result<PathBuf, String> {
    let dir = app_data_dir()?.join("series_covers");
    fs::create_dir_all(&dir).map_err(|e| format!("Erro ao criar pasta series_covers: {e}"))?;
    Ok(dir)
}

pub fn youtube_client_secret_path() -> Result<PathBuf, String> {
    Ok(app_data_dir()?.join("youtube_client_secret.json"))
}

pub fn youtube_token_path() -> Result<PathBuf, String> {
    Ok(app_data_dir()?.join("youtube_token.json"))
}

pub fn drive_token_path() -> Result<PathBuf, String> {
    Ok(app_data_dir()?.join("drive_token.json"))
}

fn is_safe_asset_filename(name: &str) -> bool {
    !name.is_empty()
        && name != "."
        && !name.contains("..")
        && !name.contains('/')
        && !name.contains('\\')
        && !name.contains('\0')
}

fn is_portable_asset_path(portable: &str) -> bool {
    for dir in PORTABLE_ASSET_DIRS {
        if let Some(rest) = portable.strip_prefix(&format!("{dir}/")) {
            return is_safe_asset_filename(rest);
        }
    }
    false
}

pub fn to_portable_asset_path(raw: &str, base_dir: &Path) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return String::new();
    }

    let normalized = trimmed.replace('\\', "/");
    let stripped_dot = normalized.strip_prefix("./").unwrap_or(&normalized);

    // Relative form: series_covers/<name> or face_refs/<name>
    let stripped_lower = stripped_dot.to_ascii_lowercase();
    for dir in PORTABLE_ASSET_DIRS {
        let prefix = format!("{dir}/");
        if stripped_lower.starts_with(&prefix) {
            let rest = &stripped_dot[prefix.len()..];
            if is_safe_asset_filename(rest) {
                return format!("{dir}/{rest}");
            }
            return trimmed.to_string();
        }
    }

    // Inside explicit base_dir
    let base_norm = base_dir
        .to_string_lossy()
        .replace('\\', "/")
        .trim_end_matches('/')
        .to_string();
    let norm_lower = normalized.to_ascii_lowercase();
    let base_prefix = format!("{}/", base_norm.to_ascii_lowercase());
    if norm_lower.starts_with(&base_prefix) {
        let rel = &normalized[base_prefix.len()..];
        let rel_lower = rel.to_ascii_lowercase();
        for dir in PORTABLE_ASSET_DIRS {
            let prefix = format!("{dir}/");
            if rel_lower.starts_with(&prefix) {
                let rest = &rel[prefix.len()..];
                if is_safe_asset_filename(rest) {
                    return format!("{dir}/{rest}");
                }
                return trimmed.to_string();
            }
        }
    }

    // Absolute path from another PC containing /series_covers/<name> or /face_refs/<name>
    for dir in PORTABLE_ASSET_DIRS {
        let marker = format!("/{dir}/");
        if let Some(pos) = norm_lower.rfind(&marker) {
            let rest = &normalized[pos + marker.len()..];
            if is_safe_asset_filename(rest) {
                return format!("{dir}/{rest}");
            }
        }
    }

    trimmed.to_string()
}

pub fn to_local_asset_path(raw: &str, base_dir: &Path) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return String::new();
    }

    let portable = to_portable_asset_path(trimmed, base_dir);
    if is_portable_asset_path(&portable) {
        let os_rel = portable.replace('/', std::path::MAIN_SEPARATOR_STR);
        return base_dir.join(os_rel).to_string_lossy().to_string();
    }

    trimmed.to_string()
}

pub fn normalize_app_data_for_disk(data: &AppData, base_dir: &Path) -> AppData {
    let mut normalized = data.clone();
    for s in &mut normalized.series {
        s.cover_path = to_portable_asset_path(&s.cover_path, base_dir);
    }
    for p in &mut normalized.face_refs {
        *p = to_portable_asset_path(p, base_dir);
    }
    for expr in &mut normalized.face_expressions {
        expr.path = to_portable_asset_path(&expr.path, base_dir);
    }
    normalized
}

pub fn resolve_app_data_for_runtime(data: &mut AppData, base_dir: &Path) {
    for s in &mut data.series {
        s.cover_path = to_local_asset_path(&s.cover_path, base_dir);
    }
    for p in &mut data.face_refs {
        *p = to_local_asset_path(p, base_dir);
    }
    for expr in &mut data.face_expressions {
        expr.path = to_local_asset_path(&expr.path, base_dir);
    }
}

pub fn is_app_data_effectively_empty(data: &AppData) -> bool {
    data.series.is_empty()
        && data.face_refs.is_empty()
        && data.face_expressions.is_empty()
        && data.settings.gemini_api_key.trim().is_empty()
}

fn write_config_atomic(path: &Path, json: &str) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("Erro ao criar pasta de config: {e}"))?;
    }
    let tmp_path = path.with_file_name(format!("config.{}.tmp", uuid::Uuid::new_v4()));
    fs::write(&tmp_path, json).map_err(|e| format!("Erro ao gravar config temporário: {e}"))?;
    fs::rename(&tmp_path, path).map_err(|e| {
        let _ = fs::remove_file(&tmp_path);
        format!("Erro ao atualizar config.json: {e}")
    })
}

pub fn load_app_data() -> Result<AppData, String> {
    let base_dir = app_data_dir()?;
    let path = base_dir.join("config.json");
    if !path.exists() {
        return Ok(AppData::default());
    }
    let content = fs::read_to_string(&path).map_err(|e| format!("Erro ao ler config.json: {e}"))?;
    let mut data: AppData =
        serde_json::from_str(&content).map_err(|e| format!("Erro ao interpretar config.json: {e}"))?;
    resolve_app_data_for_runtime(&mut data, &base_dir);
    Ok(data)
}

pub fn save_app_data(data: &mut AppData) -> Result<(), String> {
    let base_dir = app_data_dir()?;
    let path = base_dir.join("config.json");
    data.updated_at_ms = now_epoch_ms();
    let portable = normalize_app_data_for_disk(data, &base_dir);
    let json =
        serde_json::to_string_pretty(&portable).map_err(|e| format!("Erro ao serializar config: {e}"))?;
    write_config_atomic(&path, &json)?;
    resolve_app_data_for_runtime(data, &base_dir);
    Ok(())
}

pub fn ensure_portable_config_on_disk() -> Result<(), String> {
    let base_dir = app_data_dir()?;
    let path = base_dir.join("config.json");
    if !path.exists() {
        return Ok(());
    }
    let content = fs::read_to_string(&path).map_err(|e| format!("Erro ao ler config.json: {e}"))?;
    let mut data: AppData =
        serde_json::from_str(&content).map_err(|e| format!("Erro ao interpretar config.json: {e}"))?;

    let normalized = normalize_app_data_for_disk(&data, &base_dir);
    let paths_changed = normalized.series.iter().zip(&data.series).any(|(a, b)| a.cover_path != b.cover_path)
        || normalized.face_refs != data.face_refs
        || normalized
            .face_expressions
            .iter()
            .zip(&data.face_expressions)
            .any(|(a, b)| a.path != b.path);
    let needs_timestamp = data.updated_at_ms == 0 && !is_app_data_effectively_empty(&data);

    if paths_changed || needs_timestamp {
        if needs_timestamp {
            let mtime_ms = fs::metadata(&path)
                .and_then(|m| m.modified())
                .ok()
                .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                .map(|d| d.as_millis() as u64)
                .filter(|&ms| ms > 0);
            data.updated_at_ms = mtime_ms.unwrap_or_else(now_epoch_ms);
        }
        let mut to_write = normalize_app_data_for_disk(&data, &base_dir);
        to_write.updated_at_ms = data.updated_at_ms;
        let json = serde_json::to_string_pretty(&to_write)
            .map_err(|e| format!("Erro ao serializar config: {e}"))?;
        write_config_atomic(&path, &json)?;
    }

    Ok(())
}

pub fn remove_unused_cover_file(old_cover_path: &str, remaining_series: &[SeriesProfile]) {
    let Ok(base_dir) = app_data_dir() else {
        return;
    };
    let old_portable = to_portable_asset_path(old_cover_path, &base_dir);
    if !old_portable.starts_with("series_covers/") || !is_portable_asset_path(&old_portable) {
        return;
    }
    let still_used = remaining_series
        .iter()
        .any(|s| to_portable_asset_path(&s.cover_path, &base_dir) == old_portable);
    if !still_used {
        let target = base_dir.join(old_portable.replace('/', std::path::MAIN_SEPARATOR_STR));
        let _ = fs::remove_file(target);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn default_settings_match_expected_models_and_tracks() {
        let s = AppSettings::default();
        assert_eq!(s.gemini_text_model, "gemini-4-hydrogen");
        assert_eq!(s.gemini_image_model, "gemini-nano-banana-3");
        assert_eq!(s.default_game_track, 2);
        assert_eq!(s.default_mic_track, 3);
        assert!(!s.prompt_seo_title.trim().is_empty());
        assert!(!s.prompt_seo_description.trim().is_empty());
        assert!(!s.prompt_seo_moments.trim().is_empty());
        assert!(s.prompt_thumbnail.contains("perfil 3/4"));
        assert!(!s.prompt_thumbnail.contains("olhando diretamente para a câmera"));
        assert!(s.prompt_thumbnail.contains("Caso tenha monstro"));
        assert!(s.prompt_thumbnail.contains("Caso tenha paisagem"));
        assert!(s.prompt_thumbnail.contains("Caso tenha algum objeto"));
        assert!(s.prompt_thumbnail.contains("NÃO INVENTE MONSTROS"));
    }

    #[test]
    fn legacy_prompt_seo_deserializes_with_new_defaults() {
        let legacy_json = r#"{"gemini_api_key":"abc","prompt_seo":"old","transcription_model":"large-v3","transcription_language":"pt"}"#;
        let parsed: AppSettings = serde_json::from_str(legacy_json).unwrap();
        assert_eq!(parsed.gemini_api_key, "abc");
        assert_eq!(parsed.prompt_seo_title, DEFAULT_PROMPT_SEO_TITLE);
        assert_eq!(parsed.prompt_seo_description, DEFAULT_PROMPT_SEO_DESCRIPTION);
        assert_eq!(parsed.prompt_seo_moments, DEFAULT_PROMPT_SEO_MOMENTS);
    }

    #[test]
    fn app_data_roundtrip_json() {
        let data = AppData {
            settings: AppSettings::default(),
            series: vec![SeriesProfile {
                id: "1".into(),
                game_name: "Queen's Domain".into(),
                title_pattern: "{jogo} #{episodio} - {titulo}".into(),
                game_summary: "RPG de ação".into(),
                hashtags: "#QueensDomain #GameplayPTBR #RPG".into(),
                youtube_tags: "Queen's Domain, gameplay pt-br, rpg".into(),
                context_prompt: "Queen's Domain".into(),
                cover_path: String::new(),
                youtube_playlist_id: "PL123456".into(),
            }],
            face_refs: vec![],
            face_expressions: vec![],
            updated_at_ms: 1_735_689_600_000,
        };
        let s = serde_json::to_string(&data).unwrap();
        let parsed: AppData = serde_json::from_str(&s).unwrap();
        assert_eq!(parsed.series.len(), 1);
        assert_eq!(parsed.series[0].game_name, "Queen's Domain");
        assert_eq!(parsed.series[0].youtube_tags, "Queen's Domain, gameplay pt-br, rpg");
        assert_eq!(parsed.series[0].youtube_playlist_id, "PL123456");
        assert_eq!(parsed.updated_at_ms, 1_735_689_600_000);

        let legacy_series_json = r#"{"id":"2","game_name":"Legacy","title_pattern":"{jogo}","game_summary":"","context_prompt":""}"#;
        let legacy_series: SeriesProfile = serde_json::from_str(legacy_series_json).unwrap();
        assert_eq!(legacy_series.youtube_playlist_id, "");

        let legacy_app_data: AppData = serde_json::from_str(r#"{"series":[]}"#).unwrap();
        assert_eq!(legacy_app_data.updated_at_ms, 0);
    }

    #[test]
    fn portable_asset_paths_normalize_and_resolve_across_pcs() {
        let base_dir = Path::new(r"C:\Users\novo\AppData\Roaming\CreatorConsole");

        assert_eq!(
            to_portable_asset_path(
                r"C:\Users\antigo\AppData\Roaming\CreatorConsole\series_covers\cover_123.jpg",
                base_dir
            ),
            "series_covers/cover_123.jpg"
        );
        assert_eq!(
            to_portable_asset_path(
                r"C:\Users\novo\AppData\Roaming\CreatorConsole\face_refs\face_abc.png",
                base_dir
            ),
            "face_refs/face_abc.png"
        );
        assert_eq!(
            to_portable_asset_path(r"series_covers\cover_rel.webp", base_dir),
            "series_covers/cover_rel.webp"
        );
        assert_eq!(
            to_portable_asset_path("./face_refs/expr_1.jpg", base_dir),
            "face_refs/expr_1.jpg"
        );
        assert_eq!(to_portable_asset_path("  ", base_dir), "");
        assert_eq!(
            to_portable_asset_path("series_covers/../secret.json", base_dir),
            "series_covers/../secret.json"
        );
        assert_eq!(
            to_portable_asset_path("series_covers/nested/a.jpg", base_dir),
            "series_covers/nested/a.jpg"
        );

        let resolved_cover = to_local_asset_path("series_covers/cover_123.jpg", base_dir);
        assert_eq!(
            resolved_cover,
            base_dir
                .join("series_covers")
                .join("cover_123.jpg")
                .to_string_lossy()
                .to_string()
        );

        let resolved_other_pc = to_local_asset_path(
            r"C:\Users\outro\AppData\Roaming\CreatorConsole\face_refs\face_abc.png",
            base_dir,
        );
        assert_eq!(
            resolved_other_pc,
            base_dir
                .join("face_refs")
                .join("face_abc.png")
                .to_string_lossy()
                .to_string()
        );

        // External non-managed paths remain unchanged
        let external = r"D:\Games\custom.png";
        assert_eq!(to_portable_asset_path(external, base_dir), external);
        assert_eq!(to_local_asset_path(external, base_dir), external);
    }

    #[test]
    fn normalize_and_resolve_app_data_roundtrip() {
        let base_dir = Path::new(r"C:\Users\tester\AppData\Roaming\CreatorConsole");
        let data = AppData {
            settings: AppSettings::default(),
            series: vec![SeriesProfile {
                id: "s1".into(),
                game_name: "Test".into(),
                title_pattern: "{jogo}".into(),
                game_summary: String::new(),
                hashtags: String::new(),
                youtube_tags: String::new(),
                context_prompt: String::new(),
                cover_path: r"C:\Users\other\AppData\Roaming\CreatorConsole\series_covers\c1.png".into(),
                youtube_playlist_id: String::new(),
            }],
            face_refs: vec![
                r"C:\Users\other\AppData\Roaming\CreatorConsole\face_refs\f1.jpg".into(),
            ],
            face_expressions: vec![FaceExpression {
                id: "e1".into(),
                label: "Chocado".into(),
                path: r"face_refs\e1.png".into(),
            }],
            updated_at_ms: 42,
        };

        let disk = normalize_app_data_for_disk(&data, base_dir);
        assert_eq!(disk.series[0].cover_path, "series_covers/c1.png");
        assert_eq!(disk.face_refs[0], "face_refs/f1.jpg");
        assert_eq!(disk.face_expressions[0].path, "face_refs/e1.png");

        let mut runtime = disk.clone();
        resolve_app_data_for_runtime(&mut runtime, base_dir);
        assert!(runtime.series[0].cover_path.ends_with("series_covers\\c1.png") || runtime.series[0].cover_path.ends_with("series_covers/c1.png"));
        assert!(runtime.face_refs[0].starts_with(&base_dir.to_string_lossy().to_string()));
        assert!(runtime.face_expressions[0].path.starts_with(&base_dir.to_string_lossy().to_string()));
    }
}
