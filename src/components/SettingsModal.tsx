import { useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Cloud,
  CloudOff,
  Eye,
  EyeOff,
  FileCode2,
  ImagePlus,
  KeyRound,
  Loader2,
  LogOut,
  RefreshCw,
  RotateCcw,
  Sparkles,
  Trash2,
  Upload,
  UserCircle2,
  Youtube,
} from "lucide-react";
import { api } from "../lib/tauri";
import type {
  AppSettings,
  DriveSyncUiState,
  GoogleAccountStatus,
} from "../types";
import { Modal } from "./Modal";

const DEFAULT_PROMPT_SEO_TITLE = `Você é um estrategista especialista em crescimento e CTR do YouTube para canais de gameplay em português do Brasil.

### Contexto do Vídeo
- Nome do jogo: {jogo}
- Número do episódio: #{episodio}
- Padrão obrigatório de título: {padrao_titulo}
- Breve explicação base sobre o jogo: {resumo_jogo}
- Instruções adicionais do criador: {instrucoes_extras}

### Regras Obrigatórias para Títulos (10 opções variadas)
1. TODOS os 10 títulos devem seguir EXATAMENTE o padrão informado acima.
2. Explore 10 ângulos realmente distintos do episódio (exploração, chefes, descobertas, perrengues, progresso, escolhas, sustos, humor).
3. A parte do título curto deve ter 2 a 4 palavras, ser direta, natural e descritiva — SEM exageros, SEM clickbait, SEM tudo em MAIÚSCULAS e SEM pontos de exclamação exagerados.
4. Evite repetir a mesma estrutura ou palavras-chave em vários títulos.

### Transcrição do Microfone do Episódio
{transcricao}`;

const DEFAULT_PROMPT_SEO_DESCRIPTION = `Você é um roteirista especialista em descrições naturais e otimizadas para YouTube em canais de gameplay em português do Brasil.

### Contexto do Vídeo
- Nome do jogo: {jogo}
- Número do episódio: #{episodio}
- Explicação base do jogo (já será adicionada antes do seu texto): {resumo_jogo}
- Instruções adicionais do criador: {instrucoes_extras}

### Regras Obrigatórias para a Descrição do Episódio (\`episode_summary\`)
1. Escreva apenas 2 a 3 frases curtas, envolventes e naturais resumindo exclusivamente o que aconteceu neste episódio.
2. Escreva SEMPRE em **primeira pessoa** (como se fosse o próprio criador falando com o público: 'Neste episódio começamos...', 'Exploramos...', 'Enfrentei...', 'Descobrimos...').
3. **NUNCA escreva em terceira pessoa e NUNCA cite o nome do criador** (ex: nunca cite o nome próprio do criador, nem diga 'o criador...' ou 'o jogador...').
4. NÃO repita a explicação base do jogo e NÃO inclua hashtags — ambos são anexados automaticamente pela Série.
5. NÃO entregue os grandes spoilers do final do episódio; crie curiosidade na medida certa.

### Transcrição do Microfone do Episódio
{transcricao}`;

const DEFAULT_PROMPT_SEO_MOMENTS = `Você é um diretor de thumbnails especialista em CTR e retenção visual no YouTube para canais de gameplay em português do Brasil.

### Contexto do Vídeo
- Nome do jogo: {jogo}
- Número do episódio: #{episodio}
- Breve explicação base sobre o jogo: {resumo_jogo}
- Instruções adicionais do criador: {instrucoes_extras}

### Regras Obrigatórias para Momentos Marcantes (3 sugestões)
1. Analise a transcrição e escolha exatamente **3 momentos** de maior emoção, humor, tensão, susto, descoberta ou luta contra chefe.
2. Use os timestamps reais (\`timestamp_seconds\` e \`timestamp_label\` no formato \`HH:MM:SS\`) exatamente onde esses momentos ocorrem na transcrição.
3. Priorize momentos que rendam uma boa imagem visual na tela do jogo (chefes, inimigos marcantes, situações absurdas, vitórias, mortes inesperadas).
4. Para cada momento, sugira um \`thumb_text\` curtíssimo e chamativo (2 a 4 palavras) e a \`recommended_expression\` ideal para o rosto do criador (ex: chocado, rindo muito, tenso).
5. Distribua os 3 momentos ao longo do episódio sempre que possível.

### Transcrição do Microfone do Episódio
{transcricao}`;

const DEFAULT_PROMPT_THUMBNAIL = `Crie uma fotografia/arte cinematográfica minimalista em 16:9 para thumbnail de YouTube de gameplay.

### Composição Minimalista Obrigatória (Fiel ao Contexto do Print do Jogo)
1. **Rosto do Criador na parte ESQUERDA (Ângulo Perfil 3/4 Olhando para a Cena)**: Use as primeiras imagens de referência do rosto do criador (se fornecidas) para preservar EXATAMENTE seus traços faciais reais, cabelo, barba e identidade com qualidade fotográfica hiper-realista, com a expressão facial: **{expressao}**. **POSE E ÂNGULO OBRIGATÓRIOS**: Posicione-o no lado ESQUERDO em **ângulo perfil 3/4 virado para a DIREITA** (rosto e ombros girados ~35°–45° em direção ao centro-direita da imagem, reagindo à cena — **NUNCA de frente 100% frontal e NUNCA olhando para a câmera**), com rosto e ombros limpos e iluminação natural integrada à cena. **OLHOS 100% ALINHADOS E NATURAIS (NUNCA vesgo/estrábico): ambas as pupilas perfeitamente paralelas e focadas juntas na cena à direita.** **PROIBIDO adicionar acessórios (óculos, headset, fones, chapéus, bonés, joias) ou mãos/braços perto do rosto.**
2. **Foco Principal Guiado pelo Contexto do Print (centro-direita) — PRESERVE AO MÁXIMO OS TRAÇOS ORIGINAIS**: Analise o print/frame do jogo fornecido para obter o contexto real da cena e aplique o destaque de acordo com o que realmente existe nele:
   - **Caso tenha monstro, inimigo ou chefe no print**: destaque esse monstro/inimigo no centro-direita, mantendo FIELMENTE seu design, silhueta, rosto, armadura, armas, proporções e estilo visual característico (NÃO redesenhe nem substitua por outro monstro genérico), com foco nítido, contraste rico e iluminação dramática de recorte (rim light).
   - **Caso tenha paisagem ou cenário (sem monstro)**: dê o destaque cinematográfico à própria paisagem/cenário, valorizando atmosfera, iluminação dramática, composição e profundidade — **NÃO adicione nem invente nenhum monstro ou inimigo**.
   - **Caso tenha algum objeto ou elemento específico (item, estrutura, portal, NPC, construção, mecanismo, etc.)**: dê destaque cinematográfico fiel a esse objeto/elemento específico no centro-direita, preservando sua aparência original do print com foco nítido e iluminação dramática — **NÃO adicione monstros nem elementos inexistentes**.
3. **Background Cinematográfico 100% LIMPO**: Use o cenário real do print/frame do jogo fornecido (ou de **{jogo}** caso nenhum print seja enviado) com cores ricas e iluminação cinematográfica — aplicando leve profundidade de campo apenas quando houver um elemento em destaque para separar do fundo, ou mantendo nitidez ampla quando o foco for a própria paisagem.

### PROIBIÇÕES ABSOLUTAS (NÃO PODE APARECER NA IMAGEM)
- **NÃO INVENTE MONSTROS OU ELEMENTOS INEXISTENTES**: Se o print do jogo não possuir monstro, chefe ou inimigo, NÃO adicione, crie ou insira nenhum monstro, criatura ou inimigo na thumbnail. Respeite 100% o contexto real do print.
- **ZERO TEXTO**: NÃO coloque nenhuma letra, palavra, título, número, '#1', logo ou marca d'água em nenhum lugar da imagem (o aplicativo adicionará o selo oficial '#01' no canto superior direito depois).
- **ZERO INTERFACE DE JOGO (HUD)**: Remova 100% das barras de vida/mana/stamina (topo esquerdo), barra de vida e nome de chefe (parte inferior), inventário, ícones e janela de webcam/facecam.
- **ZERO MÃOS OU ARMAS EM PRIMEIRA PESSOA**: Remova completamente as mãos, braços, espadas, facas ou armas do jogador em primeiro plano (cantos inferiores).
- **ZERO SETAS, CÍRCULOS, EMOJIS OU EFEITOS CLICKBAIT**: Nenhuma seta vermelha, contorno neon artificial ou poluição visual.
- **Direção extra do criador**: {estilo_extra}`;

const DEFAULT_PROMPT_SERIES_INFO = `Pesquise sobre o jogo '{jogo}' e responda em português do Brasil:
1. Uma explicação bem curta e atraente (1 a 2 frases) sobre o que é o jogo, pronta para ir na descrição de todos os episódios da série no YouTube.
2. De 3 a 5 hashtags fixas para toda a série (sem espaços, começando com #, ex: #NomeDoJogo #GameplayPTBR #RPG).
3. De 15 a 25 tags fortes de busca para o YouTube (nome do jogo, variações em PT-BR, gameplay, série, gênero, mecânicas e termos relacionados), totalizando no máximo 480 caracteres.
4. Uma lista concisa de termos, nomes próprios, gênero e palavras-chave do jogo (separados por vírgula) para ajudar na transcrição automática e SEO.`;

type SettingsTab = "general" | "face" | "prompts" | "youtube";
type PromptKey =
  | "prompt_seo_title"
  | "prompt_seo_description"
  | "prompt_seo_moments"
  | "prompt_thumbnail"
  | "prompt_series_info";

const PROMPT_DEFS: {
  key: PromptKey;
  label: string;
  title: string;
  defaultValue: string;
  vars: string[];
}[] = [
  {
    key: "prompt_seo_title",
    label: "1. Títulos",
    title: "Prompt de Títulos (YouTube SEO)",
    defaultValue: DEFAULT_PROMPT_SEO_TITLE,
    vars: ["{jogo}", "{episodio}", "{padrao_titulo}", "{resumo_jogo}", "{instrucoes_extras}", "{transcricao}"],
  },
  {
    key: "prompt_seo_description",
    label: "2. Descrição",
    title: "Prompt de Descrição do Episódio (YouTube SEO)",
    defaultValue: DEFAULT_PROMPT_SEO_DESCRIPTION,
    vars: ["{jogo}", "{episodio}", "{resumo_jogo}", "{instrucoes_extras}", "{transcricao}"],
  },
  {
    key: "prompt_seo_moments",
    label: "3. Momentos",
    title: "Prompt de Momentos Marcantes (Thumbnail)",
    defaultValue: DEFAULT_PROMPT_SEO_MOMENTS,
    vars: ["{jogo}", "{episodio}", "{resumo_jogo}", "{instrucoes_extras}", "{transcricao}"],
  },
  {
    key: "prompt_thumbnail",
    label: "4. Thumbnail",
    title: "Prompt de Miniatura / Thumbnail (Nano Banana)",
    defaultValue: DEFAULT_PROMPT_THUMBNAIL,
    vars: ["{jogo}", "{episodio}", "{texto_thumb}", "{expressao}", "{estilo_extra}"],
  },
  {
    key: "prompt_series_info",
    label: "5. Série",
    title: "Prompt de Resumo Automático da Série",
    defaultValue: DEFAULT_PROMPT_SERIES_INFO,
    vars: ["{jogo}"],
  },
];

interface SettingsModalProps {
  open: boolean;
  onClose: () => void;
  initialTab?: SettingsTab;
  settings: AppSettings;
  faceRefs: string[];
  onSaved: (settings: AppSettings) => void;
  onFaceRefsUpdated: (refs: string[]) => void;
  youtubeStatus: GoogleAccountStatus | null;
  onYoutubeStatusChange: (status: GoogleAccountStatus) => void;
  driveSyncStatus: DriveSyncUiState;
  onSyncDrive: () => void;
}

export function SettingsModal({
  open,
  onClose,
  initialTab = "general",
  settings,
  faceRefs,
  onSaved,
  onFaceRefsUpdated,
  youtubeStatus,
  onYoutubeStatusChange,
  driveSyncStatus,
  onSyncDrive,
}: SettingsModalProps) {
  const [activeTab, setActiveTab] = useState<SettingsTab>(initialTab);
  const [activePrompt, setActivePrompt] = useState<PromptKey>("prompt_seo_title");
  const [form, setForm] = useState<AppSettings>(settings);
  const [showKey, setShowKey] = useState(false);
  const [autoSaveState, setAutoSaveState] = useState<"idle" | "saving" | "saved">("idle");
  const [testing, setTesting] = useState(false);
  const [ytBusy, setYtBusy] = useState<
    | null
    | "import"
    | "connect_yt"
    | "disconnect_yt"
    | "connect_drive"
    | "disconnect_drive"
    | "remove"
    | "refresh"
  >(null);
  const [ytError, setYtError] = useState<string | null>(null);
  const [driveError, setDriveError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ ok: boolean; msg: string } | null>(null);

  const formRef = useRef<AppSettings>(form);
  formRef.current = form;
  const dirtyRef = useRef(false);
  const saveTimerRef = useRef<number | null>(null);
  const wasOpenRef = useRef(false);

  useEffect(() => {
    if (open && !wasOpenRef.current) {
      formRef.current = settings;
      setForm(settings);
      setActiveTab(initialTab);
      setFeedback(null);
      setYtError(null);
      setDriveError(null);
      setShowKey(false);
      dirtyRef.current = false;
      setAutoSaveState("idle");
    } else if (!open && wasOpenRef.current && saveTimerRef.current !== null) {
      window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    wasOpenRef.current = open;
  }, [open, settings, initialTab]);

  useEffect(() => {
    return () => {
      if (saveTimerRef.current !== null) {
        window.clearTimeout(saveTimerRef.current);
      }
    };
  }, []);

  const handleImportClientSecret = async () => {
    const file = await api.pickJsonFile();
    if (!file) return;
    setYtBusy("import");
    setYtError(null);
    setDriveError(null);
    try {
      const next = await api.importYoutubeClientSecret(file);
      onYoutubeStatusChange(next);
      setFeedback({ ok: true, msg: "client_secret.json importado com sucesso." });
    } catch (err) {
      setYtError(String(err));
    } finally {
      setYtBusy(null);
    }
  };

  const handleConnectYoutube = async () => {
    setYtBusy("connect_yt");
    setYtError(null);
    try {
      const next = await api.connectYoutube();
      onYoutubeStatusChange(next);
      if (next.connected) {
        setFeedback({
          ok: true,
          msg: `Canal conectado: ${next.channel_title || "YouTube"}.`,
        });
      } else if (next.error) {
        setYtError(next.error);
      }
    } catch (err) {
      setYtError(String(err));
    } finally {
      setYtBusy(null);
    }
  };

  const handleConnectDrive = async () => {
    setYtBusy("connect_drive");
    setDriveError(null);
    try {
      const next = await api.connectGoogleDrive();
      onYoutubeStatusChange(next);
      if (next.drive_connected) {
        setFeedback({
          ok: true,
          msg: `Google Drive conectado${next.drive_email ? ` (${next.drive_email})` : ""}.`,
        });
      } else if (next.drive_error) {
        setDriveError(next.drive_error);
      }
    } catch (err) {
      setDriveError(String(err));
    } finally {
      setYtBusy(null);
    }
  };

  const handleRefreshYoutube = async () => {
    setYtBusy("refresh");
    setYtError(null);
    setDriveError(null);
    try {
      const next = await api.getYoutubeStatus();
      onYoutubeStatusChange(next);
    } catch (err) {
      setYtError(String(err));
    } finally {
      setYtBusy(null);
    }
  };

  const handleDisconnectYoutube = async () => {
    setYtBusy("disconnect_yt");
    setYtError(null);
    try {
      const next = await api.disconnectYoutube();
      onYoutubeStatusChange(next);
      setFeedback({ ok: true, msg: "Canal do YouTube desconectado." });
    } catch (err) {
      setYtError(String(err));
    } finally {
      setYtBusy(null);
    }
  };

  const handleDisconnectDrive = async () => {
    setYtBusy("disconnect_drive");
    setDriveError(null);
    try {
      const next = await api.disconnectGoogleDrive();
      onYoutubeStatusChange(next);
      setFeedback({ ok: true, msg: "Google Drive desconectado." });
    } catch (err) {
      setDriveError(String(err));
    } finally {
      setYtBusy(null);
    }
  };

  const handleRemoveClientSecret = async () => {
    setYtBusy("remove");
    setYtError(null);
    setDriveError(null);
    try {
      const next = await api.removeYoutubeClientSecret();
      onYoutubeStatusChange(next);
      setFeedback({ ok: true, msg: "Credenciais do Google Cloud removidas." });
    } catch (err) {
      setYtError(String(err));
    } finally {
      setYtBusy(null);
    }
  };

  const persistSettings = async (next: AppSettings) => {
    setAutoSaveState("saving");
    try {
      const updated = await api.saveSettings(next);
      onSaved(updated.settings);
      dirtyRef.current = false;
      setAutoSaveState("saved");
    } catch (err) {
      setAutoSaveState("idle");
      setFeedback({ ok: false, msg: `Erro ao salvar configurações: ${String(err)}` });
    }
  };

  const updateForm = (patch: Partial<AppSettings>, immediate = false) => {
    const next = { ...formRef.current, ...patch };
    formRef.current = next;
    setForm(next);
    dirtyRef.current = true;
    setAutoSaveState("idle");

    if (saveTimerRef.current !== null) {
      window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }

    if (immediate) {
      void persistSettings(next);
    } else {
      saveTimerRef.current = window.setTimeout(() => {
        saveTimerRef.current = null;
        void persistSettings(formRef.current);
      }, 400);
    }
  };

  const handleClose = () => {
    if (saveTimerRef.current !== null) {
      window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    if (dirtyRef.current) {
      void persistSettings(formRef.current);
    }
    setAutoSaveState("idle");
    onClose();
  };

  const handleTestGemini = async () => {
    setTesting(true);
    setFeedback(null);
    try {
      const res = await api.testGemini(form.gemini_api_key, form.gemini_text_model);
      setFeedback({
        ok: true,
        msg: `Conexão OK com ${res.model} (resposta: "${res.reply}").`,
      });
    } catch (err) {
      setFeedback({ ok: false, msg: `Falha ao conectar no Gemini: ${String(err)}` });
    } finally {
      setTesting(false);
    }
  };

  const handleAddFaceRefs = async () => {
    const picked = await api.pickImageFiles(true);
    if (!picked.length) return;
    let latest = faceRefs;
    for (const p of picked) {
      const updated = await api.addFaceRef(p);
      latest = updated.face_refs;
    }
    onFaceRefsUpdated(latest);
  };

  const handleRemoveFaceRef = async (path: string) => {
    const updated = await api.removeFaceRef(path);
    onFaceRefsUpdated(updated.face_refs);
  };

  const currentPromptDef = PROMPT_DEFS.find((p) => p.key === activePrompt) ?? PROMPT_DEFS[0];

  const headerActions = (
    <div className="flex items-center gap-2">
      {autoSaveState === "saving" && (
        <span className="inline-flex items-center gap-1 rounded-full bg-zinc-800 px-2 py-0.5 text-[10px] text-zinc-300">
          <Loader2 className="h-2.5 w-2.5 animate-spin" />
          Salvando...
        </span>
      )}
      {autoSaveState === "saved" && (
        <span className="inline-flex items-center gap-1 rounded-full border border-emerald-800/70 bg-emerald-950/60 px-2 py-0.5 text-[10px] text-emerald-300">
          <Check className="h-2.5 w-2.5" />
          Salvo
        </span>
      )}
    </div>
  );

  const footer = (
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div className="min-w-0 flex-1">
        {feedback && (
          <div
            className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs ${
              feedback.ok
                ? "border-emerald-800 bg-emerald-950/50 text-emerald-300"
                : "border-rose-800 bg-rose-950/50 text-rose-300"
            }`}
          >
            {feedback.ok && <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />}
            <span className="truncate">{feedback.msg}</span>
          </div>
        )}
      </div>

      <button
        type="button"
        onClick={handleClose}
        className="shrink-0 rounded-lg border border-zinc-700 bg-zinc-800 px-4 py-2 text-xs font-medium text-zinc-200 hover:bg-zinc-700"
      >
        Fechar
      </button>
    </div>
  );

  return (
    <Modal
      open={open}
      onClose={handleClose}
      title="Configurações"
      subtitle="Alterações são salvas automaticamente · API, faixas do OBS, rosto, prompts e Conta Google"
      size="2xl"
      headerActions={headerActions}
      footer={footer}
    >
      <div className="space-y-5">
        {/* Navegação de abas */}
        <div className="flex flex-wrap gap-1 rounded-xl border border-zinc-800 bg-zinc-950 p-1">
          {[
            { id: "general" as SettingsTab, label: "Geral & API", icon: KeyRound },
            {
              id: "face" as SettingsTab,
              label: `Fotos do Rosto (${faceRefs.length}/5)`,
              icon: UserCircle2,
            },
            { id: "prompts" as SettingsTab, label: "Prompts do Gemini", icon: FileCode2 },
            { id: "youtube" as SettingsTab, label: "Conta Google", icon: Youtube },
          ].map((tabItem) => {
            const Icon = tabItem.icon;
            const active = activeTab === tabItem.id;
            return (
              <button
                key={tabItem.id}
                type="button"
                onClick={() => setActiveTab(tabItem.id)}
                className={`inline-flex flex-1 items-center justify-center gap-2 rounded-lg px-3 py-2 text-xs font-semibold transition ${
                  active
                    ? "bg-indigo-600 text-white"
                    : "text-zinc-400 hover:bg-zinc-800/80 hover:text-zinc-100"
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
                {tabItem.label}
              </button>
            );
          })}
        </div>

        {/* Aba Geral & API */}
        {activeTab === "general" && (
          <div className="space-y-5">
            <section className="space-y-4 rounded-xl border border-zinc-800 bg-zinc-950/60 p-4">
              <div className="flex items-center gap-2 text-sm font-semibold text-indigo-400">
                <KeyRound className="h-4 w-4" />
                <span>Gemini API (Google AI Studio)</span>
              </div>

              <div className="space-y-1.5">
                <label className="text-xs font-medium text-zinc-300">API Key do Gemini</label>
                <div className="flex gap-2">
                  <div className="relative flex-1">
                    <input
                      type={showKey ? "text" : "password"}
                      value={form.gemini_api_key}
                      onChange={(e) => updateForm({ gemini_api_key: e.target.value })}
                      placeholder="AIza..."
                      className="w-full rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-2 pr-10 text-sm text-zinc-100 focus:border-indigo-500 focus:outline-none"
                    />
                    <button
                      type="button"
                      onClick={() => setShowKey((s) => !s)}
                      className="absolute right-2.5 top-2.5 text-zinc-400 hover:text-zinc-200"
                      title={showKey ? "Ocultar chave" : "Mostrar chave"}
                    >
                      {showKey ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                    </button>
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleTestGemini()}
                    disabled={testing || !form.gemini_api_key.trim()}
                    className="inline-flex shrink-0 items-center gap-2 rounded-lg border border-zinc-700 bg-zinc-800 px-3.5 py-2 text-xs font-medium text-zinc-200 hover:bg-zinc-700 disabled:opacity-50"
                  >
                    {testing ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : (
                      <Sparkles className="h-4 w-4 text-amber-400" />
                    )}
                    Testar conexão
                  </button>
                </div>
                <p className="text-xs text-zinc-500">
                  Salva em <code>%APPDATA%\CreatorConsole\config.json</code> e sincronizada na
                  pasta oculta do Google Drive quando a Conta Google está conectada.
                </p>
              </div>

              <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                <div className="space-y-1.5">
                  <label className="text-xs font-medium text-zinc-300">
                    Modelo de Texto (SEO / Títulos)
                  </label>
                  <input
                    type="text"
                    value={form.gemini_text_model}
                    onChange={(e) => updateForm({ gemini_text_model: e.target.value })}
                    className="w-full rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-2 text-sm text-zinc-100 focus:border-indigo-500 focus:outline-none"
                  />
                  <div className="flex flex-wrap gap-1.5 pt-0.5">
                    {["gemini-4-hydrogen", "gemini-4-neon", "gemini-helium"].map((m) => (
                      <button
                        key={m}
                        type="button"
                        onClick={() => updateForm({ gemini_text_model: m }, true)}
                        className={`rounded border px-2 py-0.5 text-[11px] ${
                          form.gemini_text_model === m
                            ? "border-indigo-500 bg-indigo-500/20 text-indigo-300"
                            : "border-zinc-700 bg-zinc-800/70 text-zinc-400 hover:text-zinc-200"
                        }`}
                      >
                        {m}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="space-y-1.5">
                  <label className="text-xs font-medium text-zinc-300">
                    Modelo de Imagem (Thumbnail)
                  </label>
                  <input
                    type="text"
                    value={form.gemini_image_model}
                    onChange={(e) => updateForm({ gemini_image_model: e.target.value })}
                    className="w-full rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-2 text-sm text-zinc-100 focus:border-indigo-500 focus:outline-none"
                  />
                  <p className="text-[11px] text-zinc-500">Recomendado: gemini-nano-banana-3</p>
                </div>
              </div>
            </section>

            <section className="space-y-4 rounded-xl border border-zinc-800 bg-zinc-950/60 p-4">
              <div className="text-sm font-semibold text-zinc-200">Faixas Padrão do OBS</div>
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <label className="text-xs font-medium text-zinc-300">Faixa do Jogo</label>
                  <input
                    type="number"
                    min={1}
                    max={10}
                    value={form.default_game_track}
                    onChange={(e) =>
                      updateForm({ default_game_track: Number(e.target.value) || 2 })
                    }
                    className="w-full rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-2 text-sm text-zinc-100"
                  />
                </div>

                <div className="space-y-1.5">
                  <label className="text-xs font-medium text-zinc-300">Faixa do Microfone</label>
                  <input
                    type="number"
                    min={1}
                    max={10}
                    value={form.default_mic_track}
                    onChange={(e) =>
                      updateForm({ default_mic_track: Number(e.target.value) || 3 })
                    }
                    className="w-full rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-2 text-sm text-zinc-100"
                  />
                </div>
              </div>
              <p className="text-[11px] text-zinc-500">
                A transcrição local usa sempre o <code>Qwen3-ASR 1.7B</code> com detecção
                automática de idioma e escolha automática de GPU/CPU.
              </p>
            </section>
          </div>
        )}

        {/* Aba Fotos do Rosto */}
        {activeTab === "face" && (
          <section className="space-y-4 rounded-xl border border-zinc-800 bg-zinc-950/60 p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-sm font-semibold text-white">
                <UserCircle2 className="h-4 w-4 text-indigo-400" />
                <span>Fotos de Referência do Seu Rosto ({faceRefs.length}/5)</span>
              </div>
              <button
                type="button"
                onClick={() => void handleAddFaceRefs()}
                className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-indigo-500"
              >
                <ImagePlus className="h-4 w-4" />
                Adicionar fotos do rosto
              </button>
            </div>

            <p className="text-xs leading-relaxed text-zinc-400">
              Cadastre 3 a 5 fotos bem iluminadas em perfil 3/4 virado para a direita (olhando
              para a cena). Elas valem para todos os vídeos e permitem que o Nano Banana gere
              expressões faciais mantendo seus traços reais e o ângulo ideal.
            </p>

            {faceRefs.length > 0 ? (
              <div className="grid grid-cols-2 gap-3 pt-1 sm:grid-cols-3 md:grid-cols-5">
                {faceRefs.map((path) => (
                  <div
                    key={path}
                    className="group relative aspect-square overflow-hidden rounded-xl border border-zinc-700 bg-zinc-900"
                  >
                    <img
                      src={api.toAssetUrl(path)}
                      alt="Referência do rosto"
                      className="h-full w-full object-cover"
                    />
                    <button
                      type="button"
                      onClick={() => void handleRemoveFaceRef(path)}
                      className="absolute right-1.5 top-1.5 rounded-md bg-black/80 p-1.5 text-zinc-300 opacity-0 transition group-hover:opacity-100 hover:text-rose-400"
                      title="Remover"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            ) : (
              <div className="rounded-xl border border-dashed border-zinc-800 p-8 text-center text-xs text-zinc-500">
                Nenhuma foto de referência cadastrada ainda.
              </div>
            )}
          </section>
        )}

        {/* Aba Prompts do Gemini */}
        {activeTab === "prompts" && (
          <section className="space-y-4">
            <div className="flex flex-wrap gap-1.5">
              {PROMPT_DEFS.map((p) => {
                const active = activePrompt === p.key;
                return (
                  <button
                    key={p.key}
                    type="button"
                    onClick={() => setActivePrompt(p.key)}
                    className={`rounded-lg border px-3 py-1.5 text-xs font-medium transition ${
                      active
                        ? "border-indigo-500 bg-indigo-500/20 text-indigo-200"
                        : "border-zinc-800 bg-zinc-950 text-zinc-400 hover:border-zinc-700 hover:text-zinc-200"
                    }`}
                  >
                    {p.label}
                  </button>
                );
              })}
            </div>

            <div className="space-y-2.5 rounded-xl border border-zinc-800 bg-zinc-950/60 p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label className="text-sm font-semibold text-white">
                  {currentPromptDef.title}
                </label>
                <button
                  type="button"
                  onClick={() =>
                    updateForm({ [currentPromptDef.key]: currentPromptDef.defaultValue }, true)
                  }
                  className="inline-flex items-center gap-1 rounded-md border border-zinc-700 bg-zinc-800 px-2.5 py-1 text-[11px] text-zinc-300 hover:bg-zinc-700 hover:text-white"
                >
                  <RotateCcw className="h-3 w-3" />
                  Restaurar padrão
                </button>
              </div>

              <textarea
                rows={14}
                value={form[currentPromptDef.key] || currentPromptDef.defaultValue}
                onChange={(e) => updateForm({ [currentPromptDef.key]: e.target.value })}
                className="w-full rounded-lg border border-zinc-700 bg-zinc-900 p-3 font-mono text-xs leading-relaxed text-zinc-200 focus:border-indigo-500 focus:outline-none"
              />

              <p className="text-[11px] text-zinc-500">
                Variáveis disponíveis:{" "}
                {currentPromptDef.vars.map((v, i) => (
                  <span key={v}>
                    <code>{v}</code>
                    {i < currentPromptDef.vars.length - 1 ? ", " : ""}
                  </span>
                ))}
              </p>
            </div>
          </section>
        )}

        {/* Aba Conta Google (YouTube + Google Drive separados para suportar Canal de Marca) */}
        {activeTab === "youtube" && (
          <div className="space-y-4">
            {/* 1. Credenciais Google Cloud (compartilhadas) */}
            <section className="space-y-3 rounded-xl border border-zinc-800 bg-zinc-950/60 p-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="min-w-0">
                  <div className="text-sm font-semibold text-white">
                    Credenciais Google Cloud (<code>client_secret.json</code>)
                  </div>
                  <p className="text-xs text-zinc-400">
                    {youtubeStatus?.has_client_secret
                      ? "Arquivo importado e compartilhado entre YouTube e Google Drive."
                      : "Importe o client_secret.json baixado do Google Cloud Console para habilitar YouTube e Drive."}
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void handleImportClientSecret()}
                    disabled={ytBusy !== null}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-700 bg-zinc-800 px-3 py-1.5 text-xs font-medium text-zinc-200 hover:bg-zinc-700 disabled:opacity-50"
                  >
                    {ytBusy === "import" ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Upload className="h-3.5 w-3.5 text-indigo-400" />
                    )}
                    {youtubeStatus?.has_client_secret
                      ? "Trocar JSON"
                      : "Importar client_secret.json"}
                  </button>

                  {youtubeStatus?.has_client_secret && (
                    <>
                      <button
                        type="button"
                        onClick={() => void handleRefreshYoutube()}
                        disabled={ytBusy !== null}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-700 bg-zinc-800 px-2.5 py-1.5 text-xs text-zinc-200 hover:bg-zinc-700 disabled:opacity-50"
                        title="Atualizar status"
                      >
                        <RefreshCw className={`h-3.5 w-3.5 ${ytBusy === "refresh" ? "animate-spin" : ""}`} />
                        Atualizar
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleRemoveClientSecret()}
                        disabled={ytBusy !== null}
                        className="inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs text-zinc-400 hover:bg-rose-950/60 hover:text-rose-300 disabled:opacity-50"
                        title="Remover credenciais e desconectar YouTube e Drive"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                        Remover
                      </button>
                    </>
                  )}
                </div>
              </div>

              {youtubeStatus?.offline && (
                <div className="flex items-start gap-2 rounded-lg border border-zinc-700 bg-zinc-900/80 px-3 py-2 text-xs text-zinc-300">
                  <CloudOff className="mt-0.5 h-3.5 w-3.5 shrink-0 text-zinc-400" />
                  <span>
                    Sem conexão com a internet no momento. O app continua funcionando normalmente com
                    os dados locais.
                  </span>
                </div>
              )}

              <p className="text-[11px] text-zinc-500">
                <code>youtube_client_secret.json</code>, <code>youtube_token.json</code>,{" "}
                <code>drive_token.json</code> e <code>sync_state.json</code> ficam apenas localmente
                em <code>%APPDATA%\CreatorConsole\</code> (nunca vão para a nuvem).
              </p>
            </section>

            {/* 2. YouTube (Upload e Playlists — compatível com Canal de Marca) */}
            <section className="space-y-3 rounded-xl border border-zinc-800 bg-zinc-950/60 p-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex min-w-0 items-center gap-3">
                  {youtubeStatus?.connected && youtubeStatus.channel_thumbnail ? (
                    <img
                      src={youtubeStatus.channel_thumbnail}
                      alt={youtubeStatus.channel_title || "Canal YouTube"}
                      className="h-10 w-10 shrink-0 rounded-full border border-zinc-700 object-cover"
                    />
                  ) : (
                    <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full border border-zinc-800 bg-zinc-900">
                      <Youtube className="h-5 w-5 text-rose-400" />
                    </div>
                  )}

                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="truncate text-sm font-semibold text-white">
                        {youtubeStatus?.connected
                          ? youtubeStatus.channel_title || "Canal conectado"
                          : youtubeStatus?.token_expired
                            ? "YouTube — sessão expirada"
                            : "YouTube (Upload e Playlists)"}
                      </span>
                      {youtubeStatus?.connected && (
                        <span className="inline-flex shrink-0 items-center gap-1 rounded-full border border-emerald-700/70 bg-emerald-950/60 px-2 py-0.5 text-[10px] font-semibold text-emerald-300">
                          <Youtube className="h-2.5 w-2.5" />
                          YouTube OK
                        </span>
                      )}
                    </div>
                    <p className="truncate text-xs text-zinc-400">
                      {youtubeStatus?.connected
                        ? youtubeStatus.channel_handle || youtubeStatus.channel_id
                        : youtubeStatus?.has_client_secret
                          ? "Conecte seu canal pessoal ou Canal de Marca (Brand Account)."
                          : "Importe o client_secret.json acima primeiro."}
                    </p>
                  </div>
                </div>

                <div className="flex shrink-0 flex-wrap items-center gap-2">
                  {youtubeStatus?.has_client_secret && !youtubeStatus.connected && (
                    <button
                      type="button"
                      onClick={() => void handleConnectYoutube()}
                      disabled={ytBusy !== null}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-rose-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-rose-500 disabled:opacity-50"
                    >
                      {ytBusy === "connect_yt" ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Youtube className="h-3.5 w-3.5" />
                      )}
                      {ytBusy === "connect_yt" ? "Aguardando navegador..." : "Conectar YouTube"}
                    </button>
                  )}

                  {youtubeStatus?.connected && (
                    <>
                      <button
                        type="button"
                        onClick={() => void handleConnectYoutube()}
                        disabled={ytBusy !== null}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-rose-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-rose-500 disabled:opacity-50"
                      >
                        {ytBusy === "connect_yt" ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <Youtube className="h-3.5 w-3.5" />
                        )}
                        {ytBusy === "connect_yt" ? "Aguardando..." : "Trocar canal"}
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleDisconnectYoutube()}
                        disabled={ytBusy !== null}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-700 bg-zinc-800 px-2.5 py-1.5 text-xs font-medium text-zinc-200 hover:bg-zinc-700 disabled:opacity-50"
                      >
                        {ytBusy === "disconnect_yt" ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <LogOut className="h-3.5 w-3.5" />
                        )}
                        Desconectar
                      </button>
                    </>
                  )}
                </div>
              </div>

              {youtubeStatus?.token_expired && (
                <div className="flex items-start gap-2 rounded-lg border border-amber-600/60 bg-amber-950/30 px-3 py-2 text-xs text-amber-200">
                  <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-400" />
                  <span>
                    {youtubeStatus.error ||
                      "Sua sessão do YouTube expirou (no modo 'Testando', expira a cada 7 dias). Clique em Conectar YouTube para renovar."}
                  </span>
                </div>
              )}

              {(ytError || (youtubeStatus?.error && !youtubeStatus?.token_expired && !youtubeStatus?.offline)) && (
                <div className="rounded-lg border border-rose-800 bg-rose-950/50 px-3 py-2 text-xs text-rose-300">
                  {ytError || youtubeStatus?.error}
                </div>
              )}

              <p className="text-[11px] text-zinc-500">
                Canal de Marca (Brand Account) funciona normalmente aqui porque este login pede apenas
                permissões do YouTube.
              </p>
            </section>

            {/* 3. Google Drive (Nuvem — Pasta Oculta drive.appdata) */}
            <section className="space-y-3 rounded-xl border border-zinc-800 bg-zinc-950/60 p-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex min-w-0 items-center gap-3">
                  <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full border border-zinc-800 bg-zinc-900">
                    <Cloud className="h-5 w-5 text-sky-400" />
                  </div>

                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="truncate text-sm font-semibold text-white">
                        {youtubeStatus?.drive_connected
                          ? youtubeStatus.drive_email || "Google Drive conectado"
                          : youtubeStatus?.drive_token_expired
                            ? "Google Drive — sessão expirada"
                            : "Google Drive (Backup na Nuvem)"}
                      </span>
                      {youtubeStatus?.drive_connected && (
                        <span className="inline-flex shrink-0 items-center gap-1 rounded-full border border-sky-700/70 bg-sky-950/60 px-2 py-0.5 text-[10px] font-semibold text-sky-300">
                          <Cloud className="h-2.5 w-2.5" />
                          Drive OK
                        </span>
                      )}
                    </div>
                    <p className="truncate text-xs text-zinc-400">
                      {youtubeStatus?.drive_connected
                        ? "Pasta oculta do app (drive.appdata)"
                        : youtubeStatus?.has_client_secret
                          ? "Conecte sua conta Google pessoal para sincronizar séries e configurações."
                          : "Importe o client_secret.json acima primeiro."}
                    </p>
                  </div>
                </div>

                <div className="flex shrink-0 flex-wrap items-center gap-2">
                  {youtubeStatus?.has_client_secret && !youtubeStatus.drive_connected && (
                    <button
                      type="button"
                      onClick={() => void handleConnectDrive()}
                      disabled={ytBusy !== null}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-sky-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-sky-500 disabled:opacity-50"
                    >
                      {ytBusy === "connect_drive" ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Cloud className="h-3.5 w-3.5" />
                      )}
                      {ytBusy === "connect_drive"
                        ? "Aguardando navegador..."
                        : "Conectar Google Drive"}
                    </button>
                  )}

                  {youtubeStatus?.drive_connected && (
                    <>
                      <button
                        type="button"
                        onClick={onSyncDrive}
                        disabled={driveSyncStatus.status === "syncing" || ytBusy !== null}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-sky-700/70 bg-sky-600/20 px-3 py-1.5 text-xs font-semibold text-sky-200 hover:bg-sky-600/30 disabled:opacity-50"
                      >
                        {driveSyncStatus.status === "syncing" ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <RefreshCw className="h-3.5 w-3.5" />
                        )}
                        {driveSyncStatus.status === "syncing"
                          ? "Sincronizando..."
                          : "Sincronizar agora"}
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleConnectDrive()}
                        disabled={ytBusy !== null}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-700 bg-zinc-800 px-2.5 py-1.5 text-xs font-medium text-zinc-200 hover:bg-zinc-700 disabled:opacity-50"
                      >
                        {ytBusy === "connect_drive" ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          "Trocar conta"
                        )}
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleDisconnectDrive()}
                        disabled={ytBusy !== null}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-700 bg-zinc-800 px-2.5 py-1.5 text-xs font-medium text-zinc-200 hover:bg-zinc-700 disabled:opacity-50"
                      >
                        {ytBusy === "disconnect_drive" ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <LogOut className="h-3.5 w-3.5" />
                        )}
                        Desconectar
                      </button>
                    </>
                  )}
                </div>
              </div>

              {youtubeStatus?.drive_token_expired && (
                <div className="flex items-start gap-2 rounded-lg border border-amber-600/60 bg-amber-950/30 px-3 py-2 text-xs text-amber-200">
                  <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-400" />
                  <span>
                    {youtubeStatus.drive_error ||
                      "Sua sessão do Google Drive expirou (no modo 'Testando', expira a cada 7 dias). Clique em Conectar Google Drive para renovar."}
                  </span>
                </div>
              )}

              {(driveError || (youtubeStatus?.drive_error && !youtubeStatus?.drive_token_expired && !youtubeStatus?.offline)) && (
                <div className="rounded-lg border border-amber-700/60 bg-amber-950/30 px-3 py-2 text-xs text-amber-200">
                  {driveError || youtubeStatus?.drive_error}
                </div>
              )}

              <p className="text-xs leading-relaxed text-zinc-400">
                Conectado separadamente usando sua conta Google pessoal (para funcionar junto com
                Canal de Marca no YouTube sem o erro de serviço indisponível). Sincroniza:{" "}
                <strong className="text-zinc-200">
                  séries, capas, fotos do rosto/expressões, prompts personalizados, configurações e{" "}
                  <code>gemini_api_key</code>
                </strong>
                . Os vídeos <code>.mkv</code> permanecem apenas no seu computador.
              </p>

              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-zinc-800/80 pt-2.5 text-[11px] text-zinc-400">
                <span>
                  {driveSyncStatus.lastSyncedAtMs
                    ? `Última sincronização: ${new Date(driveSyncStatus.lastSyncedAtMs).toLocaleString("pt-BR")}`
                    : "Nenhuma sincronização realizada neste computador ainda."}
                </span>
                {driveSyncStatus.lastMessage && driveSyncStatus.status === "synced" && (
                  <span className="text-emerald-300">{driveSyncStatus.lastMessage}</span>
                )}
              </div>

              {driveSyncStatus.error && driveSyncStatus.status === "error" && (
                <div className="rounded-lg border border-rose-800 bg-rose-950/50 px-3 py-2 text-xs text-rose-300">
                  {driveSyncStatus.error}
                </div>
              )}
            </section>

            {/* 4. Guia de configuração no Google Cloud */}
            <section className="space-y-2.5 rounded-xl border border-zinc-800 bg-zinc-950/40 p-4 text-xs text-zinc-300">
              <div className="font-semibold text-white">
                Como configurar o <code>client_secret.json</code> (gratuito no Google Cloud)
              </div>
              <ol className="list-decimal space-y-1.5 pl-5 leading-relaxed text-zinc-400">
                <li>
                  Acesse o <strong>Google Cloud Console</strong> e crie um projeto gratuito.
                </li>
                <li>
                  Em <strong>APIs e Serviços → Biblioteca</strong>, ative a{" "}
                  <strong>YouTube Data API v3</strong> e a <strong>Google Drive API</strong>.
                </li>
                <li>
                  Em <strong>Tela de permissão OAuth</strong> (Externo), preencha nome/e-mail e
                  adicione o seu e-mail Google em <strong>Usuários de teste</strong>.
                </li>
                <li>
                  Em <strong>Credenciais → Criar credenciais → ID do cliente OAuth</strong>,
                  escolha <strong>App para computador (Desktop app)</strong>.
                </li>
                <li>
                  Baixe o JSON, importe acima e conecte separadamente o{" "}
                  <strong>YouTube</strong> (escolhendo seu Canal de Marca se houver) e o{" "}
                  <strong>Google Drive</strong> (escolhendo sua conta Google pessoal) usando o mesmo{" "}
                  <code>client_secret.json</code>.
                </li>
              </ol>
              <p className="border-t border-zinc-800/80 pt-2 text-[11px] text-zinc-500">
                Observações: projetos em modo <strong>Testando</strong> expiram o login a cada 7
                dias (basta reconectar). Projetos pessoais não auditados enviam vídeos como{" "}
                <strong>Privado</strong>.
              </p>
            </section>
          </div>
        )}
      </div>
    </Modal>
  );
}
