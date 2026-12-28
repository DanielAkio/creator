use serde::{Deserialize, Serialize};
use std::fs;
use std::path::PathBuf;

pub const DEFAULT_PROMPT_SEO: &str = "Você é um estrategista especialista em crescimento e métricas do YouTube (CTR, retenção e SEO) para canais de gameplay em português do Brasil.\n\n### Contexto da Série\n- Nome do jogo: {jogo}\n- Número do episódio: #{episodio}\n- Padrão obrigatório de título: {padrao_titulo}\n- Breve explicação base sobre o jogo: {resumo_jogo}\n- Instruções adicionais do criador: {instrucoes_extras}\n\n### Regras Obrigatórias\n1. **Títulos (10 opções variadas)**: TODOS devem seguir EXATAMENTE o padrão da série informado acima. Gere 10 sugestões bem distintas entre si, explorando diferentes momentos/ângulos do episódio (exploração, chefes, descobertas, perrengues, progresso). A parte do título curto deve ter 2 a 4 palavras, ser direta, natural e descritiva — SEM exageros, SEM clickbait, SEM tudo em MAIÚSCULAS e SEM exclamações exageradas.\n2. **Resumo do Episódio (`episode_summary`)**: Escreva apenas 2 a 3 frases curtas em **primeira pessoa** (como se fosse o próprio criador falando com o público: 'Neste episódio começamos...', 'Exploramos...', 'Enfrentei...', 'Descobrimos...'). **NUNCA escreva em terceira pessoa e NUNCA cite o nome do criador** (nunca diga 'Daniel...', 'o criador...', 'o jogador...'). Não repita a explicação do jogo e não entregue todos os spoilers; a explicação do jogo e as hashtags da série serão anexadas automaticamente.\n3. **Tags**: 12 a 20 tags fortes para busca no YouTube (nome do jogo, variações em PT-BR, gameplay, série, gênero, elementos citados no episódio), totalizando no máximo 480 caracteres.\n4. **Momentos Marcantes (3 sugestões para a Miniatura)**: Aqui sim capriche no apelo visual e no CTR! Escolha 3 momentos de maior emoção/humor/tensão usando os timestamps reais da transcrição, sugerindo para cada um um texto curtíssimo e chamativo (2–4 palavras) para a miniatura e a expressão facial ideal do criador.\n\n### Transcrição do Microfone do Episódio\n{transcricao}";

pub const DEFAULT_PROMPT_THUMBNAIL: &str = "Crie uma fotografia/arte cinematográfica minimalista em 16:9 para thumbnail de YouTube de gameplay.\n\n### Composição Minimalista Obrigatória (EXATAMENTE apenas 3 elementos visuais na arte)\n1. **Rosto do Criador na parte ESQUERDA**: Use as primeiras imagens de referência do rosto do criador (se fornecidas) para preservar EXATAMENTE seus traços faciais reais, cabelo, barba e identidade com qualidade fotográfica hiper-realista, com a expressão facial: **{expressao}**. Posicione-o no lado ESQUERDO (rosto e ombros limpos), com iluminação natural integrada à cena. **OLHOS 100% ALINHADOS E NATURAIS (NUNCA vesgo/estrábico): ambas as pupilas devem estar perfeitamente paralelas e focadas na mesma direção (olhando diretamente para a câmera ou ambos alinhados para o mesmo ponto).** **PROIBIDO adicionar acessórios (óculos, headset, fones, chapéus, bonés, joias) ou mãos/braços perto do rosto.**\n2. **Inimigo / Chefe / Objeto em Destaque (centro-direita) — PRESERVE AO MÁXIMO OS TRAÇOS ORIGINAIS**: Mantenha FIELMENTE o design, silhueta, rosto, armadura, armas, proporções e estilo visual característico dos inimigos/monstros presentes no frame do jogo fornecido (NÃO redesenhe nem substitua por outro monstro genérico), AO MESMO TEMPO em que dá forte destaque cinematográfico com foco nítido, contraste rico e iluminação dramática de recorte (rim light).\n3. **Background Cinematográfico 100% LIMPO**: Use o cenário do frame do jogo fornecido (ou de **{jogo}**) com cores ricas e leve profundidade de campo para destacar ainda mais os inimigos.\n\n### PROIBIÇÕES ABSOLUTAS (NÃO PODE APARECER NA IMAGEM)\n- **ZERO TEXTO**: NÃO coloque nenhuma letra, palavra, título, número, '#1', logo ou marca d'água em nenhum lugar da imagem (o aplicativo adicionará o selo oficial '#01' no canto superior direito depois).\n- **ZERO INTERFACE DE JOGO (HUD)**: Remova 100% das barras de vida/mana/stamina (topo esquerdo), barra de vida e nome de chefe (parte inferior), inventário, ícones e janela de webcam/facecam.\n- **ZERO MÃOS OU ARMAS EM PRIMEIRA PESSOA**: Remova completamente as mãos, braços, espadas, facas ou armas do jogador em primeiro plano (cantos inferiores).\n- **ZERO SETAS, CÍRCULOS, EMOJIS OU EFEITOS CLICKBAIT**: Nenhuma seta vermelha, contorno neon artificial ou poluição visual.\n- **Direção extra do criador**: {estilo_extra}";

pub const DEFAULT_PROMPT_SERIES_INFO: &str = "Pesquise sobre o jogo '{jogo}' e responda em português do Brasil:\n1. Uma explicação bem curta e atraente (1 a 2 frases) sobre o que é o jogo, pronta para ir na descrição de todos os episódios da série no YouTube.\n2. De 3 a 5 hashtags fixas para toda a série (sem espaços, começando com #, ex: #NomeDoJogo #GameplayPTBR #RPG).\n3. Uma lista concisa de termos, nomes próprios, gênero e palavras-chave do jogo (separados por vírgula) para ajudar na transcrição automática (Whisper) e SEO.";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct AppSettings {
    pub gemini_api_key: String,
    pub gemini_text_model: String,
    pub gemini_image_model: String,
    pub default_game_track: u32,
    pub default_mic_track: u32,
    pub whisper_model: String,
    pub whisper_language: String,
    pub prompt_seo: String,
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
            whisper_model: "large-v3".to_string(),
            whisper_language: "pt".to_string(),
            prompt_seo: DEFAULT_PROMPT_SEO.to_string(),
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
    pub last_episode: u32,
    pub context_prompt: String,
    #[serde(default)]
    pub cover_path: String,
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
}

pub fn app_data_dir() -> Result<PathBuf, String> {
    let base = dirs::config_dir().ok_or_else(|| "Não foi possível localizar a pasta AppData.".to_string())?;
    let dir = base.join("CreatorConsole");
    fs::create_dir_all(&dir).map_err(|e| format!("Erro ao criar pasta de config: {e}"))?;
    Ok(dir)
}

pub fn config_file_path() -> Result<PathBuf, String> {
    Ok(app_data_dir()?.join("config.json"))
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

pub fn load_app_data() -> Result<AppData, String> {
    let path = config_file_path()?;
    if !path.exists() {
        return Ok(AppData::default());
    }
    let content = fs::read_to_string(&path).map_err(|e| format!("Erro ao ler config.json: {e}"))?;
    serde_json::from_str(&content).map_err(|e| format!("Erro ao interpretar config.json: {e}"))
}

pub fn save_app_data(data: &AppData) -> Result<(), String> {
    let path = config_file_path()?;
    let json = serde_json::to_string_pretty(data).map_err(|e| format!("Erro ao serializar config: {e}"))?;
    fs::write(&path, json).map_err(|e| format!("Erro ao salvar config.json: {e}"))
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
        assert_eq!(s.whisper_model, "large-v3");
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
                last_episode: 3,
                context_prompt: "Queen's Domain".into(),
                cover_path: String::new(),
            }],
            face_refs: vec![],
            face_expressions: vec![],
        };
        let s = serde_json::to_string(&data).unwrap();
        let parsed: AppData = serde_json::from_str(&s).unwrap();
        assert_eq!(parsed.series.len(), 1);
        assert_eq!(parsed.series[0].game_name, "Queen's Domain");
    }
}
