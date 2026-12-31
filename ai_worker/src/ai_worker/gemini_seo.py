"""Geração de metadados YouTube (Título, Descrição e Momentos) via Gemini SDK."""

from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
import json
import re
import time
from typing import Callable, TypeVar
from urllib.parse import quote_plus
from urllib.request import Request, urlopen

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
    youtube_tags: list[str] = Field(
        description="Lista de 15 a 25 tags fortes de busca para YouTube (nome do jogo, variações em PT-BR, gameplay, série, gênero, mecânicas e termos relacionados), totalizando no máximo 480 caracteres",
    )
    context_prompt: str = Field(
        description="Lista curta de nomes próprios, gênero, mecânicas ou termos importantes do jogo para melhorar a transcrição automática e o SEO"
    )


class HighlightMoment(BaseModel):
    timestamp_seconds: int = Field(description="Segundo aproximado no vídeo onde ocorre o momento marcante")
    timestamp_label: str = Field(description="Timestamp legível no formato HH:MM:SS")
    reason: str = Field(description="Explicação curta do porquê esse momento chama atenção")
    thumb_text: str = Field(description="Texto curtíssimo (2 a 4 palavras) para colocar na miniatura")
    recommended_expression: str = Field(description="Expressão facial sugerida para o criador na miniatura (ex: chocado, rindo muito, tenso)")


class YoutubeTitlesOutput(BaseModel):
    titles: list[str] = Field(
        description="10 opções variadas de título curtas, diretas e naturais (cobrindo ângulos diferentes do episódio: exploração, chefes, momentos marcantes, progresso — sem CAPS LOCK nem exagero/clickbait) seguindo exatamente o padrão da série"
    )


class YoutubeDescriptionOutput(BaseModel):
    episode_summary: str = Field(
        description="2 a 3 frases curtas resumindo apenas o que acontece neste episódio em primeira pessoa (sem repetir a explicação do jogo e sem hashtags)"
    )


class YoutubeMomentsOutput(BaseModel):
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


def render_prompt_template(template: str, variables: dict[str, str]) -> str:
    """Substitui placeholders {chave} de forma segura sem falhar caso existam outras chaves no texto."""
    rendered = template
    for key, value in variables.items():
        rendered = rendered.replace("{" + key + "}", value)
    return rendered


def _render_custom_seo_prompt(
    custom_prompt: str,
    transcript_text: str,
    game_name: str,
    episode_number: int,
    title_pattern: str,
    game_summary: str,
    extra_instructions: str | None = None,
    include_standalone_title_note: bool = False,
) -> str:
    is_standalone = episode_number <= 0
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
    if is_standalone and include_standalone_title_note:
        rendered = f"{rendered.strip()}\n\nOBSERVAÇÃO: Este é um vídeo avulso (fora de série). NÃO coloque número de episódio (#1, #01, Ep 1) nos títulos."
    if "{transcricao}" not in custom_prompt:
        rendered = f"{rendered.strip()}\n\n### Transcrição do Microfone do Episódio\n{transcript_text.strip()}"
    return rendered


def build_seo_title_prompt(
    transcript_text: str,
    game_name: str,
    episode_number: int,
    title_pattern: str,
    game_summary: str,
    extra_instructions: str | None = None,
    custom_prompt: str | None = None,
) -> str:
    """Monta o prompt dedicado exclusivamente à criação dos títulos do YouTube."""
    is_standalone = episode_number <= 0
    if custom_prompt and custom_prompt.strip():
        return _render_custom_seo_prompt(
            custom_prompt=custom_prompt,
            transcript_text=transcript_text,
            game_name=game_name,
            episode_number=episode_number,
            title_pattern=title_pattern,
            game_summary=game_summary,
            extra_instructions=extra_instructions,
            include_standalone_title_note=True,
        )

    pattern_example = (
        title_pattern.replace("{jogo}", game_name)
        .replace("{episodio}", "" if is_standalone else str(episode_number))
        .replace("{titulo}", "<Título muito curto e natural>")
    )

    parts = [
        "Você é um estrategista especialista em crescimento e CTR do YouTube para canais de gameplay em português do Brasil.",
        "",
        "### Contexto do Vídeo",
        f"- Nome do jogo: {game_name}",
        (
            "- Episódio: vídeo avulso (fora de série, sem número de episódio)"
            if is_standalone
            else f"- Número do episódio: #{episode_number}"
        ),
        f"- Padrão obrigatório de título: {title_pattern} (exemplo: {pattern_example})",
    ]
    if game_summary.strip():
        parts.append(f"- Breve explicação base sobre o jogo: {game_summary.strip()}")
    if extra_instructions and extra_instructions.strip():
        parts.append(f"- Instruções adicionais do criador: {extra_instructions.strip()}")

    parts.extend(
        [
            "",
            "### Regras Obrigatórias para Títulos (10 opções variadas)",
            "1. TODOS os 10 títulos devem seguir EXATAMENTE o padrão informado acima.",
            "2. Explore 10 ângulos realmente distintos do episódio (exploração, chefes, descobertas, perrengues, progresso, escolhas, sustos, humor).",
            "3. A parte do título curto deve ter 2 a 4 palavras, ser direta, natural e descritiva — SEM exageros, SEM clickbait, SEM tudo em MAIÚSCULAS e SEM pontos de exclamação exagerados.",
            "4. Evite repetir a mesma estrutura ou palavras-chave em vários títulos.",
        ]
    )
    if is_standalone:
        parts.append("5. Este é um vídeo avulso (fora de série). NÃO coloque número de episódio (#1, #01, Ep 1) nos títulos.")
    parts.extend(
        [
            "",
            "### Transcrição do Microfone do Episódio",
            transcript_text.strip(),
        ]
    )
    return "\n".join(parts)


def build_seo_description_prompt(
    transcript_text: str,
    game_name: str,
    episode_number: int,
    game_summary: str,
    extra_instructions: str | None = None,
    custom_prompt: str | None = None,
) -> str:
    """Monta o prompt dedicado exclusivamente ao resumo do episódio para a descrição do YouTube."""
    is_standalone = episode_number <= 0
    if custom_prompt and custom_prompt.strip():
        return _render_custom_seo_prompt(
            custom_prompt=custom_prompt,
            transcript_text=transcript_text,
            game_name=game_name,
            episode_number=episode_number,
            title_pattern="",
            game_summary=game_summary,
            extra_instructions=extra_instructions,
            include_standalone_title_note=False,
        )

    parts = [
        "Você é um roteirista especialista em descrições naturais e otimizadas para YouTube em canais de gameplay em português do Brasil.",
        "",
        "### Contexto do Vídeo",
        f"- Nome do jogo: {game_name}",
        (
            "- Episódio: vídeo avulso (fora de série, sem número de episódio)"
            if is_standalone
            else f"- Número do episódio: #{episode_number}"
        ),
    ]
    if game_summary.strip():
        parts.append(f"- Explicação base do jogo (já será adicionada antes do seu texto): {game_summary.strip()}")
    if extra_instructions and extra_instructions.strip():
        parts.append(f"- Instruções adicionais do criador: {extra_instructions.strip()}")

    parts.extend(
        [
            "",
            "### Regras Obrigatórias para a Descrição do Episódio (`episode_summary`)",
            "1. Escreva apenas 2 a 3 frases curtas, envolventes e naturais resumindo exclusivamente o que aconteceu neste episódio.",
            "2. Escreva SEMPRE em **primeira pessoa** (como se fosse o próprio criador falando com o público: 'Neste episódio começamos...', 'Exploramos...', 'Enfrentei...', 'Descobrimos...').",
            "3. **NUNCA escreva em terceira pessoa e NUNCA cite o nome do criador** (ex: nunca cite o nome próprio do criador, nem diga 'o criador...' ou 'o jogador...').",
            "4. NÃO repita a explicação base do jogo e NÃO inclua hashtags — ambos são anexados automaticamente pela Série.",
            "5. NÃO entregue os grandes spoilers do final do episódio; crie curiosidade na medida certa.",
            "",
            "### Transcrição do Microfone do Episódio",
            transcript_text.strip(),
        ]
    )
    return "\n".join(parts)


def build_seo_moments_prompt(
    transcript_text: str,
    game_name: str,
    episode_number: int,
    game_summary: str,
    extra_instructions: str | None = None,
    custom_prompt: str | None = None,
) -> str:
    """Monta o prompt dedicado exclusivamente à seleção de 3 momentos marcantes para a thumbnail."""
    is_standalone = episode_number <= 0
    if custom_prompt and custom_prompt.strip():
        return _render_custom_seo_prompt(
            custom_prompt=custom_prompt,
            transcript_text=transcript_text,
            game_name=game_name,
            episode_number=episode_number,
            title_pattern="",
            game_summary=game_summary,
            extra_instructions=extra_instructions,
            include_standalone_title_note=False,
        )

    parts = [
        "Você é um diretor de thumbnails especialista em CTR e retenção visual no YouTube para canais de gameplay em português do Brasil.",
        "",
        "### Contexto do Vídeo",
        f"- Nome do jogo: {game_name}",
        (
            "- Episódio: vídeo avulso (fora de série, sem número de episódio)"
            if is_standalone
            else f"- Número do episódio: #{episode_number}"
        ),
    ]
    if game_summary.strip():
        parts.append(f"- Breve explicação base sobre o jogo: {game_summary.strip()}")
    if extra_instructions and extra_instructions.strip():
        parts.append(f"- Instruções adicionais do criador: {extra_instructions.strip()}")

    parts.extend(
        [
            "",
            "### Regras Obrigatórias para Momentos Marcantes (3 sugestões)",
            "1. Analise a transcrição e escolha exatamente **3 momentos** de maior emoção, humor, tensão, susto, descoberta ou luta contra chefe.",
            "2. Use os timestamps reais (`timestamp_seconds` e `timestamp_label` no formato `HH:MM:SS`) exatamente onde esses momentos ocorrem na transcrição.",
            "3. Priorize momentos que rendam uma boa imagem visual na tela do jogo (chefes, inimigos marcantes, situações absurdas, vitórias, mortes inesperadas).",
            "4. Para cada momento, sugira um `thumb_text` curtíssimo e chamativo (2 a 4 palavras) e a `recommended_expression` ideal para o rosto do criador (ex: chocado, rindo muito, tenso).",
            "5. Distribua os 3 momentos ao longo do episódio sempre que possível.",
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
    custom_prompt_title: str | None = None,
    custom_prompt_description: str | None = None,
    custom_prompt_moments: str | None = None,
) -> dict:
    """Chama a API oficial do Gemini em paralelo com 3 prompts dedicados (Títulos, Descrição e Momentos)."""
    if not api_key or not api_key.strip():
        raise ValueError("API Key do Gemini não configurada. Adicione sua chave na aba Configurações.")
    if not transcript_text or not transcript_text.strip():
        raise ValueError("A transcrição está vazia. Transcreva um vídeo ou cole um texto antes de gerar.")

    from google import genai
    from google.genai import types

    title_prompt = build_seo_title_prompt(
        transcript_text=transcript_text,
        game_name=game_name,
        episode_number=episode_number,
        title_pattern=title_pattern,
        game_summary=game_summary,
        extra_instructions=extra_instructions,
        custom_prompt=custom_prompt_title,
    )
    description_prompt = build_seo_description_prompt(
        transcript_text=transcript_text,
        game_name=game_name,
        episode_number=episode_number,
        game_summary=game_summary,
        extra_instructions=extra_instructions,
        custom_prompt=custom_prompt_description,
    )
    moments_prompt = build_seo_moments_prompt(
        transcript_text=transcript_text,
        game_name=game_name,
        episode_number=episode_number,
        game_summary=game_summary,
        extra_instructions=extra_instructions,
        custom_prompt=custom_prompt_moments,
    )

    client = genai.Client(api_key=api_key.strip())
    model_name = model.strip()

    def _generate_structured(schema_cls: type[BaseModel], prompt_text: str, temperature: float):
        response = _call_with_retry(
            lambda: client.models.generate_content(
                model=model_name,
                contents=prompt_text,
                config=types.GenerateContentConfig(
                    response_mime_type="application/json",
                    response_schema=schema_cls,
                    temperature=temperature,
                ),
            )
        )
        if response.parsed is not None and isinstance(response.parsed, schema_cls):
            return response.parsed
        return schema_cls.model_validate_json(response.text or "{}")

    with ThreadPoolExecutor(max_workers=3) as executor:
        fut_titles = executor.submit(_generate_structured, YoutubeTitlesOutput, title_prompt, 0.75)
        fut_desc = executor.submit(_generate_structured, YoutubeDescriptionOutput, description_prompt, 0.6)
        fut_moments = executor.submit(_generate_structured, YoutubeMomentsOutput, moments_prompt, 0.6)

        titles_out: YoutubeTitlesOutput = fut_titles.result()
        desc_out: YoutubeDescriptionOutput = fut_desc.result()
        moments_out: YoutubeMomentsOutput = fut_moments.result()

    hashtags_clean = clean_hashtags([series_hashtags], max_count=5) if series_hashtags.strip() else []
    episode_summary = (desc_out.episode_summary or "").strip()
    blocks = [
        game_summary.strip(),
        episode_summary,
        " ".join(hashtags_clean),
    ]
    return {
        "titles": titles_out.titles,
        "episode_summary": episode_summary,
        "hashtags": hashtags_clean,
        "description": "\n\n".join(b for b in blocks if b),
        "highlight_moments": [m.model_dump() for m in moments_out.highlight_moments],
    }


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


def search_steam_cover_url(game_name: str, timeout: float = 8.0) -> str | None:
    """Busca a imagem oficial (header_image) de um jogo na API pública da Steam."""
    name = game_name.strip()
    if not name:
        return None

    headers = {"User-Agent": "Mozilla/5.0"}

    def _fetch_json(url: str) -> dict:
        req = Request(url, headers=headers)
        with urlopen(req, timeout=timeout) as resp:
            return json.loads(resp.read().decode("utf-8"))

    try:
        search_url = (
            f"https://store.steampowered.com/api/storesearch/"
            f"?term={quote_plus(name)}&l=portuguese&cc=BR"
        )
        data = _fetch_json(search_url)
        items = [
            item
            for item in (data.get("items") or [])
            if item.get("type") == "app" and item.get("id")
        ]
        if not items:
            return None

        target_lower = name.lower()
        exact = [it for it in items if str(it.get("name", "")).strip().lower() == target_lower]
        if exact:
            chosen = exact[0]
        else:
            ignored = ("soundtrack", "ost", "artbook")
            non_extra = [
                it
                for it in items
                if not any(tok in str(it.get("name", "")).lower() for tok in ignored)
            ]
            chosen = non_extra[0] if non_extra else items[0]

        appid = chosen["id"]
        try:
            details_url = f"https://store.steampowered.com/api/appdetails?appids={appid}&filters=basic"
            details = _fetch_json(details_url)
            header_image = (
                details.get(str(appid), {})
                .get("data", {})
                .get("header_image")
            )
            if isinstance(header_image, str) and header_image.strip():
                return header_image.strip()
        except Exception:
            pass

        if appid:
            return f"https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/{appid}/header.jpg"

        tiny = chosen.get("tiny_image")
        return str(tiny).strip() if tiny else None
    except Exception:
        return None


def generate_series_info(
    api_key: str,
    model: str,
    game_name: str,
    custom_prompt: str | None = None,
) -> dict:
    """Gera automaticamente descrição breve, hashtags, tags de busca do YouTube, contexto e capa oficial da Steam."""
    if not api_key or not api_key.strip():
        raise ValueError("API Key do Gemini não configurada. Adicione sua chave na aba Configurações.")
    clean_name = game_name.strip()
    if not clean_name:
        raise ValueError("Informe o nome do jogo antes de gerar a descrição.")

    from google import genai
    from google.genai import types

    if custom_prompt and custom_prompt.strip():
        prompt = render_prompt_template(custom_prompt, {"jogo": clean_name})
    else:
        prompt = (
            f"Pesquise sobre o jogo '{clean_name}' e responda em português do Brasil:\n"
            "1. Uma explicação bem curta e atraente (1 a 2 frases) sobre o que é o jogo, pronta para ir na descrição de todos os episódios da série no YouTube.\n"
            "2. De 3 a 5 hashtags fixas para toda a série (sem espaços, começando com #, ex: #NomeDoJogo #GameplayPTBR #RPG).\n"
            "3. De 15 a 25 tags fortes de busca para o YouTube (nome do jogo, variações em PT-BR, gameplay, série, gênero, mecânicas e termos relacionados), totalizando no máximo 480 caracteres.\n"
            "4. Uma lista concisa de termos, nomes próprios, gênero e palavras-chave do jogo (separados por vírgula) para ajudar na transcrição automática e SEO."
        )

    client = genai.Client(api_key=api_key.strip())

    def _call_gemini():
        return _call_with_retry(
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

    with ThreadPoolExecutor(max_workers=2) as executor:
        fut_gemini = executor.submit(_call_gemini)
        fut_cover = executor.submit(search_steam_cover_url, clean_name)
        response = fut_gemini.result()
        steam_cover_url = fut_cover.result()

    if response.parsed is not None and isinstance(response.parsed, SeriesInfoOutput):
        parsed = response.parsed
    else:
        parsed = SeriesInfoOutput.model_validate_json(response.text or "{}")

    out = parsed.model_dump()
    out["hashtags"] = " ".join(clean_hashtags(out.get("hashtags", []), max_count=5))
    out["youtube_tags"] = ", ".join(clamp_youtube_tags(out.get("youtube_tags", []), max_chars=480))
    out["cover_url"] = steam_cover_url or ""
    return out
