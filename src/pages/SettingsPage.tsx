import { useState } from "react";
import {
  CheckCircle2,
  Eye,
  EyeOff,
  FileCode2,
  ImagePlus,
  KeyRound,
  Loader2,
  RotateCcw,
  Save,
  Sparkles,
  Trash2,
  UserCircle2,
} from "lucide-react";
import { api } from "../lib/tauri";
import type { AppSettings } from "../types";

const DEFAULT_PROMPT_SEO = `Você é um estrategista especialista em crescimento e métricas do YouTube (CTR, retenção e SEO) para canais de gameplay em português do Brasil.

### Contexto da Série
- Nome do jogo: {jogo}
- Número do episódio: #{episodio}
- Padrão obrigatório de título: {padrao_titulo}
- Breve explicação base sobre o jogo: {resumo_jogo}
- Instruções adicionais do criador: {instrucoes_extras}

### Regras Obrigatórias
1. **Títulos (10 opções variadas)**: TODOS devem seguir EXATAMENTE o padrão da série informado acima. Gere 10 sugestões bem distintas entre si, explorando diferentes momentos/ângulos do episódio (exploração, chefes, descobertas, perrengues, progresso). A parte do título curto deve ter 2 a 4 palavras, ser direta, natural e descritiva — SEM exageros, SEM clickbait, SEM tudo em MAIÚSCULAS e SEM exclamações exageradas.
2. **Resumo do Episódio (episode_summary)**: Escreva apenas 2 a 3 frases curtas em **primeira pessoa** (como se fosse o próprio criador falando com o público: "Neste episódio começamos...", "Exploramos...", "Enfrentei...", "Descobrimos..."). **NUNCA escreva em terceira pessoa e NUNCA cite o nome do criador** (nunca diga "Daniel...", "o criador...", "o jogador..."). Não repita a explicação do jogo e não entregue todos os spoilers; a explicação do jogo e as hashtags da série serão anexadas automaticamente.
3. **Tags**: 12 a 20 tags fortes para busca no YouTube (nome do jogo, variações em PT-BR, gameplay, série, gênero, elementos citados no episódio), totalizando no máximo 480 caracteres.
4. **Momentos Marcantes (3 sugestões para a Miniatura)**: Aqui sim capriche no apelo visual e no CTR! Escolha 3 momentos de maior emoção/humor/tensão usando os timestamps reais da transcrição, sugerindo para cada um um texto curtíssimo e chamativo (2–4 palavras) para a miniatura e a expressão facial ideal do criador.

### Transcrição do Microfone do Episódio
{transcricao}`;

const DEFAULT_PROMPT_THUMBNAIL = `Crie uma fotografia/arte cinematográfica minimalista em 16:9 para thumbnail de YouTube de gameplay.

### Composição Minimalista Obrigatória (EXATAMENTE apenas 3 elementos visuais na arte)
1. **Rosto do Criador na parte ESQUERDA**: Use as primeiras imagens de referência do rosto do criador (se fornecidas) para preservar EXATAMENTE seus traços faciais reais, cabelo, barba e identidade com qualidade fotográfica hiper-realista, com a expressão facial: **{expressao}**. Posicione-o no lado ESQUERDO (rosto e ombros limpos), com iluminação natural integrada à cena. **OLHOS 100% ALINHADOS E NATURAIS (NUNCA vesgo/estrábico): ambas as pupilas devem estar perfeitamente paralelas e focadas na mesma direção (olhando diretamente para a câmera ou ambos alinhados para o mesmo ponto).** **PROIBIDO adicionar acessórios (óculos, headset, fones, chapéus, bonés, joias) ou mãos/braços perto do rosto.**
2. **Inimigo / Chefe / Objeto em Destaque (centro-direita) — PRESERVE AO MÁXIMO OS TRAÇOS ORIGINAIS**: Mantenha FIELMENTE o design, silhueta, rosto, armadura, armas, proporções e estilo visual característico dos inimigos/monstros presentes no frame do jogo fornecido (NÃO redesenhe nem substitua por outro monstro genérico), AO MESMO TEMPO em que dá forte destaque cinematográfico com foco nítido, contraste rico e iluminação dramática de recorte (rim light).
3. **Background Cinematográfico 100% LIMPO**: Use o cenário do frame do jogo fornecido (ou de **{jogo}**) com cores ricas e leve profundidade de campo para destacar ainda mais os inimigos.

### PROIBIÇÕES ABSOLUTAS (NÃO PODE APARECER NA IMAGEM)
- **ZERO TEXTO**: NÃO coloque nenhuma letra, palavra, título, número, '#1', logo ou marca d'água em nenhum lugar da imagem (o aplicativo adicionará o selo oficial '#01' no canto superior direito depois).
- **ZERO INTERFACE DE JOGO (HUD)**: Remova 100% das barras de vida/mana/stamina (topo esquerdo), barra de vida e nome de chefe (parte inferior), inventário, ícones e janela de webcam/facecam.
- **ZERO MÃOS OU ARMAS EM PRIMEIRA PESSOA**: Remova completamente as mãos, braços, espadas, facas ou armas do jogador em primeiro plano (cantos inferiores).
- **ZERO SETAS, CÍRCULOS, EMOJIS OU EFEITOS CLICKBAIT**: Nenhuma seta vermelha, contorno neon artificial ou poluição visual.
- **Direção extra do criador**: {estilo_extra}`;

const DEFAULT_PROMPT_SERIES_INFO = `Pesquise sobre o jogo '{jogo}' e responda em português do Brasil:
1. Uma explicação bem curta e atraente (1 a 2 frases) sobre o que é o jogo, pronta para ir na descrição de todos os episódios da série no YouTube.
2. De 3 a 5 hashtags fixas para toda a série (sem espaços, começando com #, ex: #NomeDoJogo #GameplayPTBR #RPG).
3. Uma lista concisa de termos, nomes próprios, gênero e palavras-chave do jogo (separados por vírgula) para ajudar na transcrição automática (Whisper) e SEO.`;

interface Props {
  settings: AppSettings;
  faceRefs: string[];
  onSaved: (settings: AppSettings) => void;
  onFaceRefsUpdated: (refs: string[]) => void;
}

export function SettingsPage({
  settings,
  faceRefs,
  onSaved,
  onFaceRefsUpdated,
}: Props) {
  const [form, setForm] = useState<AppSettings>(settings);
  const [showKey, setShowKey] = useState(false);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [feedback, setFeedback] = useState<{ ok: boolean; msg: string } | null>(null);

  const handleSave = async () => {
    setSaving(true);
    setFeedback(null);
    try {
      const updated = await api.saveSettings(form);
      onSaved(updated.settings);
      setFeedback({ ok: true, msg: "Configurações salvas localmente com sucesso." });
    } catch (err) {
      setFeedback({ ok: false, msg: String(err) });
    } finally {
      setSaving(false);
    }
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

  return (
    <div className="w-full space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-2xl font-bold text-white">Configurações</h2>
          <p className="text-sm text-zinc-400">
            Chave de API do Gemini, modelos padrão, fotos de referência do rosto e prompts editáveis.
          </p>
        </div>

        <button
          type="button"
          onClick={handleSave}
          disabled={saving}
          className="inline-flex items-center gap-2 rounded-lg bg-indigo-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-indigo-500 disabled:opacity-50"
        >
          {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
          Salvar Configurações
        </button>
      </div>

      {feedback && (
        <div
          className={`flex items-center gap-2 rounded-lg border px-4 py-3 text-sm ${
            feedback.ok
              ? "border-emerald-800 bg-emerald-950/50 text-emerald-300"
              : "border-rose-800 bg-rose-950/50 text-rose-300"
          }`}
        >
          {feedback.ok && <CheckCircle2 className="w-4 h-4 shrink-0" />}
          <span>{feedback.msg}</span>
        </div>
      )}

      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
        {/* Coluna Esquerda: API, OBS e Fotos do Rosto */}
        <div className="xl:col-span-5 space-y-6">

      {/* Gemini API */}
      <section className="rounded-xl border border-zinc-800 bg-zinc-900/70 p-5 space-y-4">
        <div className="flex items-center gap-2 text-indigo-400 font-semibold">
          <KeyRound className="w-4 h-4" />
          <span>Gemini API (Google AI Studio)</span>
        </div>

        <div className="space-y-1.5">
          <label className="text-xs font-medium text-zinc-300">API Key do Gemini</label>
          <div className="flex gap-2">
            <div className="relative flex-1">
              <input
                type={showKey ? "text" : "password"}
                value={form.gemini_api_key}
                onChange={(e) => setForm({ ...form, gemini_api_key: e.target.value })}
                placeholder="AIza..."
                className="w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 pr-10 text-sm text-zinc-100 focus:border-indigo-500 focus:outline-none"
              />
              <button
                type="button"
                onClick={() => setShowKey((s) => !s)}
                className="absolute right-2.5 top-2.5 text-zinc-400 hover:text-zinc-200"
                title={showKey ? "Ocultar chave" : "Mostrar chave"}
              >
                {showKey ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            </div>
            <button
              type="button"
              onClick={handleTestGemini}
              disabled={testing || !form.gemini_api_key.trim()}
              className="inline-flex items-center gap-2 rounded-lg border border-zinc-700 bg-zinc-800 px-3.5 py-2 text-sm font-medium text-zinc-200 hover:bg-zinc-700 disabled:opacity-50"
            >
              {testing ? <Loader2 className="w-4 h-4 animate-spin" /> : <Sparkles className="w-4 h-4 text-amber-400" />}
              Testar conexão
            </button>
          </div>
          <p className="text-xs text-zinc-500">
            Salva localmente em <code>%APPDATA%\CreatorConsole\config.json</code>.
          </p>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div className="space-y-1.5">
            <label className="text-xs font-medium text-zinc-300">Modelo de Texto (SEO / Títulos)</label>
            <input
              type="text"
              value={form.gemini_text_model}
              onChange={(e) => setForm({ ...form, gemini_text_model: e.target.value })}
              className="w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm text-zinc-100 focus:border-indigo-500 focus:outline-none"
            />
            <div className="flex flex-wrap gap-1.5 pt-0.5">
              {["gemini-4-hydrogen", "gemini-4-neon", "gemini-helium"].map((m) => (
                <button
                  key={m}
                  type="button"
                  onClick={() => setForm({ ...form, gemini_text_model: m })}
                  className={`rounded px-2 py-0.5 text-[11px] border ${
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
            <label className="text-xs font-medium text-zinc-300">Modelo de Imagem (Thumbnail — Fase 2)</label>
            <input
              type="text"
              value={form.gemini_image_model}
              onChange={(e) => setForm({ ...form, gemini_image_model: e.target.value })}
              className="w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm text-zinc-100 focus:border-indigo-500 focus:outline-none"
            />
            <p className="text-[11px] text-zinc-500">Recomendado: gemini-nano-banana-3</p>
          </div>
        </div>
      </section>

      {/* OBS Tracks & Whisper */}
      <section className="rounded-xl border border-zinc-800 bg-zinc-900/70 p-5 space-y-4">
        <div className="text-sm font-semibold text-zinc-200">Padrões do OBS & Transcrição Local</div>

        <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
          <div className="space-y-1.5">
            <label className="text-xs font-medium text-zinc-300">Faixa do Jogo</label>
            <input
              type="number"
              min={1}
              max={10}
              value={form.default_game_track}
              onChange={(e) => setForm({ ...form, default_game_track: Number(e.target.value) || 2 })}
              className="w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm text-zinc-100"
            />
          </div>

          <div className="space-y-1.5">
            <label className="text-xs font-medium text-zinc-300">Faixa do Microfone</label>
            <input
              type="number"
              min={1}
              max={10}
              value={form.default_mic_track}
              onChange={(e) => setForm({ ...form, default_mic_track: Number(e.target.value) || 3 })}
              className="w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm text-zinc-100"
            />
          </div>

          <div className="space-y-1.5">
            <label className="text-xs font-medium text-zinc-300">Modelo Whisper</label>
            <select
              value={form.whisper_model}
              onChange={(e) => setForm({ ...form, whisper_model: e.target.value })}
              className="w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm text-zinc-100"
            >
              <option value="large-v3">large-v3 (Máxima qualidade)</option>
              <option value="large-v3-turbo">large-v3-turbo (Rápido)</option>
              <option value="medium">medium</option>
              <option value="small">small</option>
            </select>
          </div>

          <div className="space-y-1.5">
            <label className="text-xs font-medium text-zinc-300">Idioma Padrão</label>
            <select
              value={form.whisper_language}
              onChange={(e) => setForm({ ...form, whisper_language: e.target.value })}
              className="w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm text-zinc-100"
            >
              <option value="pt">Português (pt)</option>
              <option value="auto">Automático</option>
              <option value="en">Inglês (en)</option>
              <option value="es">Espanhol (es)</option>
            </select>
          </div>
        </div>
      </section>

      {/* Fotos de Referência do Rosto (Globais para todos os vídeos) */}
      <section className="rounded-xl border border-zinc-800 bg-zinc-900/70 p-5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-sm font-semibold text-white">
            <UserCircle2 className="w-4 h-4 text-indigo-400" />
            <span>Fotos de Referência do Seu Rosto ({faceRefs.length}/5)</span>
          </div>
          <button
            type="button"
            onClick={handleAddFaceRefs}
            className="inline-flex items-center gap-1.5 rounded-lg bg-zinc-800 px-3 py-1.5 text-xs font-medium text-zinc-200 hover:bg-zinc-700"
          >
            <ImagePlus className="w-4 h-4" />
            Adicionar fotos do rosto
          </button>
        </div>

        <p className="text-xs text-zinc-400">
          Cadastre 3 a 5 fotos bem iluminadas (frente e leve perfil). Elas valem para todos os vídeos e permitem que o Nano Banana gere expressões faciais mantendo seus traços reais.
        </p>

        {faceRefs.length > 0 ? (
          <div className="flex flex-wrap gap-3 pt-1">
            {faceRefs.map((path) => (
              <div
                key={path}
                className="group relative h-20 w-20 overflow-hidden rounded-lg border border-zinc-700 bg-zinc-950"
              >
                <img
                  src={api.toAssetUrl(path)}
                  alt="Referência do rosto"
                  className="h-full w-full object-cover"
                />
                <button
                  type="button"
                  onClick={() => handleRemoveFaceRef(path)}
                  className="absolute right-1 top-1 rounded bg-black/75 p-1 text-zinc-300 opacity-0 transition group-hover:opacity-100 hover:text-rose-400"
                  title="Remover"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            ))}
          </div>
        ) : (
          <div className="rounded-lg border border-dashed border-zinc-800 p-4 text-center text-xs text-zinc-500">
            Nenhuma foto de referência cadastrada ainda.
          </div>
        )}
      </section>
        </div>

        {/* Coluna Direita: Prompts Editáveis */}
        <div className="xl:col-span-7">
      {/* Prompts Customizáveis do Gemini */}
      <section className="rounded-xl border border-zinc-800 bg-zinc-900/70 p-5 space-y-5">
        <div className="flex items-center gap-2 text-sm font-semibold text-white">
          <FileCode2 className="w-4 h-4 text-amber-400" />
          <span>Prompts do Gemini (Editáveis)</span>
        </div>

        {/* Prompt SEO */}
        <div className="space-y-1.5">
          <div className="flex items-center justify-between gap-2">
            <label className="text-xs font-semibold text-zinc-200">
              1. Prompt de YouTube SEO (Títulos, Descrição, Hashtags, Tags e Momentos)
            </label>
            <button
              type="button"
              onClick={() => setForm({ ...form, prompt_seo: DEFAULT_PROMPT_SEO })}
              className="inline-flex items-center gap-1 rounded px-2 py-1 text-[11px] text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200"
            >
              <RotateCcw className="w-3 h-3" />
              Restaurar padrão
            </button>
          </div>
          <textarea
            rows={10}
            value={form.prompt_seo || DEFAULT_PROMPT_SEO}
            onChange={(e) => setForm({ ...form, prompt_seo: e.target.value })}
            className="w-full rounded-lg border border-zinc-700 bg-zinc-950 p-3 font-mono text-xs leading-relaxed text-zinc-200 focus:border-indigo-500 focus:outline-none"
          />
          <p className="text-[11px] text-zinc-500">
            Variáveis disponíveis: <code>{"{jogo}"}</code>, <code>{"{episodio}"}</code>,{" "}
            <code>{"{padrao_titulo}"}</code>, <code>{"{resumo_jogo}"}</code>,{" "}
            <code>{"{instrucoes_extras}"}</code>, <code>{"{transcricao}"}</code>
          </p>
        </div>

        {/* Prompt Thumbnail */}
        <div className="space-y-1.5 border-t border-zinc-800 pt-4">
          <div className="flex items-center justify-between gap-2">
            <label className="text-xs font-semibold text-zinc-200">
              2. Prompt de Miniatura / Thumbnail (Nano Banana)
            </label>
            <button
              type="button"
              onClick={() => setForm({ ...form, prompt_thumbnail: DEFAULT_PROMPT_THUMBNAIL })}
              className="inline-flex items-center gap-1 rounded px-2 py-1 text-[11px] text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200"
            >
              <RotateCcw className="w-3 h-3" />
              Restaurar padrão
            </button>
          </div>
          <textarea
            rows={8}
            value={form.prompt_thumbnail || DEFAULT_PROMPT_THUMBNAIL}
            onChange={(e) => setForm({ ...form, prompt_thumbnail: e.target.value })}
            className="w-full rounded-lg border border-zinc-700 bg-zinc-950 p-3 font-mono text-xs leading-relaxed text-zinc-200 focus:border-indigo-500 focus:outline-none"
          />
          <p className="text-[11px] text-zinc-500">
            Variáveis disponíveis: <code>{"{jogo}"}</code>, <code>{"{episodio}"}</code>,{" "}
            <code>{"{texto_thumb}"}</code>, <code>{"{expressao}"}</code>,{" "}
            <code>{"{estilo_extra}"}</code>
          </p>
        </div>

        {/* Prompt Resumo da Série */}
        <div className="space-y-1.5 border-t border-zinc-800 pt-4">
          <div className="flex items-center justify-between gap-2">
            <label className="text-xs font-semibold text-zinc-200">
              3. Prompt de Resumo Automático da Série (aba Séries)
            </label>
            <button
              type="button"
              onClick={() => setForm({ ...form, prompt_series_info: DEFAULT_PROMPT_SERIES_INFO })}
              className="inline-flex items-center gap-1 rounded px-2 py-1 text-[11px] text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200"
            >
              <RotateCcw className="w-3 h-3" />
              Restaurar padrão
            </button>
          </div>
          <textarea
            rows={4}
            value={form.prompt_series_info || DEFAULT_PROMPT_SERIES_INFO}
            onChange={(e) => setForm({ ...form, prompt_series_info: e.target.value })}
            className="w-full rounded-lg border border-zinc-700 bg-zinc-950 p-3 font-mono text-xs leading-relaxed text-zinc-200 focus:border-indigo-500 focus:outline-none"
          />
          <p className="text-[11px] text-zinc-500">
            Variável disponível: <code>{"{jogo}"}</code>
          </p>
        </div>
      </section>
        </div>
      </div>
    </div>
  );
}
