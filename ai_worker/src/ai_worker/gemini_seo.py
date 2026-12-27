"""Geração de metadados YouTube (Título, Descrição, Hashtags, Tags e Momentos) via Gemini SDK."""

from __future__ import annotations

import re
import time
from typing import Callable, TypeVar

from pydantic import BaseModel, Field

T = TypeVar("T")


def _call_with_retry(fn: Callable[[], T], max_attempts: int = 3, base_delay: float = 1.5) -> T:
    """Tenta novamente automaticamente em erros transitórios 503/429 da API do Gemini."""
    last_exc: Exception | None = None
    for attempt in range(1, max_attempts + 1):
        try:
            return fn()
        except Exception as exc:
            last_exc = exc
            msg = str(exc).upper()
            is_transient = "503" in msg or "UNAVAILABLE" in msg or "429" in msg or "RESOURCE_EXHAUSTED" in msg
            if is_transient and attempt < max_attempts:
                time.sleep(base_delay * attempt)
                continue
            raise
    assert last_exc is not None
    raise last_exc


class SeriesInfoOutput(BaseModel):
    game_summary: str = Field(
        description="Breve explicação sobre o jogo em 1 a 2 frases em português do Brasil, pronta para usar em descrições do YouTube"
    )
    hashtags: list[str] = Field(
        min_length=3,
        max_length=5,
        description="Lista com exatamente 3 a 5 hashtags fixas para toda a série sem espaços (ex: ['#QueensDomain', '#GameplayPTBR', '#RPG', '#IndieGame'])",
    )
    context_prompt: str = Field(
        description="Lista curta de nomes próprios, gênero, mecânicas ou termos importantes do jogo para melhorar a transcrição Whisper e o SEO"
    )


class HighlightMoment(BaseModel):
    timestamp_seconds: int = Field(description="Segundo aproximado no vídeo onde ocorre o momento marcante")
    timestamp_label: str = Field(description="Timestamp legível no formato HH:MM:SS")
    reason: str = Field(description="Explicação curta do porquê esse momento chama atenção")
    thumb_text: str = Field(description="Texto curtíssimo (2 a 4 palavras) para colocar na miniatura")
    recommended_expression: str = Field(description="Expressão facial sugerida para o criador na miniatura (ex: chocado, rindo muito, tenso)")


class YoutubeSeoOutput(BaseModel):
    titles: list[str] = Field(
        description="10 opções variadas de título curtas, diretas e naturais (cobrindo ângulos diferentes do episódio: exploração, chefes, momentos marcantes, progresso — sem CAPS LOCK nem exagero/clickbait) seguindo exatamente o padrão da série"
    )
    episode_summary: str = Field(
        description="2 a 3 frases curtas resumindo apenas o que acontece neste episódio (sem repetir a explicação do jogo e sem hashtags)"
    )
    tags: list[str] = Field(
        description="Lista de tags de SEO para YouTube (palavras-chave curtas em português e nome do jogo)"
    )
    highlight_moments: list[HighlightMoment] = Field(
        description="3 momentos marcantes do episódio extraídos da transcrição com timestamps para gerar a miniatura"
    )


def clean_hashtags(raw_hashtags: list[str], max_count: int = 5) -> list[str]:
    """Sanitiza hashtags removendo '#' soltos, espaços internos e duplicatas."""
    cleaned: list[str] = []
    seen: set[str] = set()
    for item in raw_hashtags:
        for token in re.split(r"[\s,]+", item.strip()):
            body = re.sub(r"[^0-9A-Za-zÀ-ÿ_]", "", token.lstrip("#"))
            if not body:
                continue
            key = body.lower()
            if key in seen:
                continue
            seen.add(key)
            cleaned.append(f"#{body}")
            if len(cleaned) >= max_count:
                return cleaned
    return cleaned


def clamp_youtube_tags(tags: list[str], max_chars: int = 480) -> list[str]:
    """Garante que a lista de tags separadas por vírgula respeite o limite de 500 caracteres do YouTube."""
    cleaned: list[str] = []
    seen: set[str] = set()
    total = 0

    for raw in tags:
        tag = raw.strip().lstrip("#")
        if not tag:
            continue
        key = tag.lower()
        if key in seen:
            continue
        extra = len(tag) + (2 if cleaned else 0)  # ", "
        if total + extra > max_chars:
            break
        seen.add(key)
        cleaned.append(tag)
        total += extra

    return cleaned


def render_prompt_template(template: str, variables: dict[str, str]) -> str:
    """Substitui placeholders {chave} de forma segura sem falhar caso existam outras chaves no texto."""
    rendered = template
    for key, value in variables.items():
        rendered = rendered.replace("{" + key + "}", value)
    return rendered


def build_seo_prompt(
    transcript_text: str,
    game_name: str,
    episode_number: int,
    title_pattern: str,
    game_summary: str,
    extra_instructions: str | None = None,
    custom_prompt: str | None = None,
) -> str:
    """Monta o prompt focado em métricas do YouTube (CTR, retenção e SEO)."""
    is_standalone = episode_number <= 0
    if custom_prompt and custom_prompt.strip():
        template = custom_prompt
        if is_standalone:
            template = template.replace("#{episodio}", "(vídeo avulso, sem número de episódio)")
        rendered = render_prompt_template(
            template,
            {
                "jogo": game_name,
                "episodio": "(sem número de episódio)" if is_standalone else str(episode_number),
                "padrao_titulo": title_pattern,
                "resumo_jogo": game_summary.strip() or "(não informado)",
                "instrucoes_extras": (extra_instructions or "").strip() or "(nenhuma)",
                "transcricao": transcript_text.strip(),
            },
        )
        if is_standalone:
            rendered = f"{rendered.strip()}\n\nOBSERVAÇÃO: Este é um vídeo avulso (fora de série). NÃO coloque número de episódio (#1, #01, Ep 1) nos títulos."
        if "{transcricao}" not in custom_prompt:
            rendered = f"{rendered.strip()}\n\n### Transcrição do Microfone do Episódio\n{transcript_text.strip()}"
        return rendered

    pattern_example = (
        title_pattern.replace("{jogo}", game_name)
        .replace("{episodio}", str(episode_number))
        .replace("{titulo}", "<Título muito curto e chamativo>")
    )

    parts = [
        "Você é um estrategista especialista em crescimento e métricas do YouTube (CTR, retenção e SEO) para canais de gameplay em português do Brasil.",
        "",
        "### Contexto da Série",
        f"- Nome do jogo: {game_name}",
        f"- Número do episódio: #{episode_number}",
        f"- Padrão obrigatório de título: {title_pattern} (exemplo: {pattern_example})",
    ]
    if game_summary.strip():
        parts.append(f"- Breve explicação base sobre o jogo: {game_summary.strip()}")
    if extra_instructions and extra_instructions.strip():
        parts.append(f"- Instruções adicionais do criador: {extra_instructions.strip()}")

    parts.extend(
        [
            "",
            "### Regras Obrigatórias",
            "1. **Títulos (10 opções variadas)**: TODOS devem seguir EXATAMENTE o padrão da série informado acima. Gere 10 sugestões bem distintas entre si, explorando diferentes momentos/ângulos do episódio (exploração, chefes, descobertas, perrengues, progresso). A parte do `<Título muito curto>` deve ser curta (2 a 4 palavras), direta, natural e descritiva — SEM exageros, SEM clickbait, SEM tudo em MAIÚSCULAS e SEM pontos de exclamação exagerados.",
            "2. **Resumo do Episódio (`episode_summary`)**: Escreva apenas 2 a 3 frases curtas em **primeira pessoa** (como se fosse o próprio criador falando com o público: 'Neste episódio começamos...', 'Exploramos...', 'Enfrentei...', 'Descobrimos...'). **NUNCA escreva em terceira pessoa e NUNCA cite o nome do criador** (ex: nunca diga 'Daniel faz...', 'o criador...', 'o jogador...'). Não repita a explicação do jogo e não inclua hashtags — ambos são anexados automaticamente da Série.",
            "3. **Tags**: 12 a 20 tags fortes para busca no YouTube (nome do jogo, variações em PT-BR, gameplay, série, gênero, elementos citados no episódio), totalizando no máximo 480 caracteres.",
            "4. **Momentos Marcantes (3 sugestões)**: Escolha 3 momentos de maior emoção/humor/tensão usando os timestamps reais da transcrição, sugerindo para cada um um texto curtíssimo (2–4 palavras) para a miniatura e a expressão facial ideal do criador.",
            "",
            "### Transcrição do Microfone do Episódio",
            transcript_text.strip(),
        ]
    )
    return "\n".join(parts)


def generate_youtube_seo(
    api_key: str,
    model: str,
    transcript_text: str,
    game_name: str,
    episode_number: int,
    title_pattern: str = "{jogo} #{episodio} - {titulo}",
    game_summary: str = "",
    series_hashtags: str = "",
    extra_instructions: str | None = None,
    custom_prompt: str | None = None,
) -> dict:
    """Chama a API oficial do Gemini (google-genai) com Structured Output."""
    if not api_key or not api_key.strip():
        raise ValueError("API Key do Gemini não configurada. Adicione sua chave na aba Configurações.")
    if not transcript_text or not transcript_text.strip():
        raise ValueError("A transcrição está vazia. Transcreva um vídeo ou cole um texto antes de gerar.")

    from google import genai
    from google.genai import types

    prompt = build_seo_prompt(
        transcript_text=transcript_text,
        game_name=game_name,
        episode_number=episode_number,
        title_pattern=title_pattern,
        game_summary=game_summary,
        extra_instructions=extra_instructions,
        custom_prompt=custom_prompt,
    )

    client = genai.Client(api_key=api_key.strip())
    response = _call_with_retry(
        lambda: client.models.generate_content(
            model=model.strip(),
            contents=prompt,
            config=types.GenerateContentConfig(
                response_mime_type="application/json",
                response_schema=YoutubeSeoOutput,
                temperature=0.7,
            ),
        )
    )

    if response.parsed is not None and isinstance(response.parsed, YoutubeSeoOutput):
        parsed = response.parsed
    else:
        parsed = YoutubeSeoOutput.model_validate_json(response.text or "{}")

    data = parsed.model_dump()
    hashtags_clean = clean_hashtags([series_hashtags], max_count=5) if series_hashtags.strip() else []
    blocks = [
        game_summary.strip(),
        (data.get("episode_summary") or "").strip(),
        " ".join(hashtags_clean),
    ]
    data["hashtags"] = hashtags_clean
    data["description"] = "\n\n".join(b for b in blocks if b)
    data["tags"] = clamp_youtube_tags(data.get("tags", []))
    data["tags_csv"] = ", ".join(data["tags"])
    return data


def test_gemini_connection(api_key: str, model: str) -> dict:
    """Valida a API key e o modelo configurado com uma chamada mínima."""
    if not api_key or not api_key.strip():
        raise ValueError("Informe uma API Key do Gemini.")

    from google import genai

    client = genai.Client(api_key=api_key.strip())
    resp = _call_with_retry(
        lambda: client.models.generate_content(
            model=model.strip(),
            contents="Responda apenas com: OK",
        )
    )
    return {
        "ok": True,
        "model": model.strip(),
        "reply": (resp.text or "OK").strip()[:40],
    }


def generate_series_info(
    api_key: str,
    model: str,
    game_name: str,
    custom_prompt: str | None = None,
) -> dict:
    """Gera automaticamente a breve explicação do jogo e o prompt de contexto usando Gemini."""
    if not api_key or not api_key.strip():
        raise ValueError("API Key do Gemini não configurada. Adicione sua chave na aba Configurações.")
    if not game_name or not game_name.strip():
        raise ValueError("Informe o nome do jogo antes de gerar a descrição.")

    from google import genai
    from google.genai import types

    if custom_prompt and custom_prompt.strip():
        prompt = render_prompt_template(custom_prompt, {"jogo": game_name.strip()})
    else:
        prompt = (
            f"Pesquise sobre o jogo '{game_name.strip()}' e responda em português do Brasil:\n"
            "1. Uma explicação bem curta e atraente (1 a 2 frases) sobre o que é o jogo, pronta para ir na descrição de todos os episódios da série no YouTube.\n"
            "2. De 3 a 5 hashtags fixas para toda a série (sem espaços, começando com #, ex: #NomeDoJogo #GameplayPTBR #RPG).\n"
            "3. Uma lista concisa de termos, nomes próprios, gênero e palavras-chave do jogo (separados por vírgula) para ajudar na transcrição automática (Whisper) e SEO."
        )

    client = genai.Client(api_key=api_key.strip())
    response = _call_with_retry(
        lambda: client.models.generate_content(
            model=model.strip(),
            contents=prompt,
            config=types.GenerateContentConfig(
                response_mime_type="application/json",
                response_schema=SeriesInfoOutput,
                temperature=0.5,
            ),
        )
    )

    if response.parsed is not None and isinstance(response.parsed, SeriesInfoOutput):
        parsed = response.parsed
    else:
        parsed = SeriesInfoOutput.model_validate_json(response.text or "{}")

    out = parsed.model_dump()
    out["hashtags"] = " ".join(clean_hashtags(out.get("hashtags", []), max_count=5))
    return out
