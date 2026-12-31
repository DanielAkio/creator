"""Geração de miniaturas (thumbnails) de YouTube via Gemini Nano Banana com múltiplas fotos de referência."""

from __future__ import annotations

import io
import re
from pathlib import Path

from PIL import Image, ImageDraw, ImageFilter, ImageFont, ImageOps

from ai_worker.gemini_seo import _call_with_retry, render_prompt_template

YOUTUBE_WIDTH = 1280
YOUTUBE_HEIGHT = 720
YOUTUBE_MAX_BYTES = 1_950_000  # YouTube exige < 2 MB


def clean_thumb_text(text: str) -> str:
    """Remove qualquer número/contador de episódio (#1, #01, EP 1) para nunca duplicar o selo oficial."""
    cleaned = re.sub(
        r"(?i)(?:^|\s)(?:ep(?:is[oó]dio)?\.?\s*#?\d+|#\d+)(?=\s|[-:–—]|$)",
        " ",
        text or "",
    )
    cleaned = re.sub(r"^[\s\-:–—|]+", "", cleaned)
    cleaned = re.sub(r"\s+", " ", cleaned).strip()
    return cleaned


def build_thumbnail_prompt(
    game_name: str,
    episode_number: int,
    thumb_text: str,
    expression: str,
    has_face_refs: bool,
    has_game_frame: bool,
    extra_style: str | None = None,
    custom_prompt: str | None = None,
) -> str:
    """Constrói um prompt focado em alto CTR no YouTube com fidelidade facial hiper-realista."""
    safe_text = clean_thumb_text(thumb_text)
    if custom_prompt and custom_prompt.strip():
        return render_prompt_template(
            custom_prompt,
            {
                "jogo": game_name,
                "episodio": str(episode_number),
                "texto_thumb": safe_text or "(nenhum)",
                "expressao": expression.strip() or "surpreso e animado",
                "estilo_extra": (extra_style or "").strip() or "(nenhuma)",
            },
        )
    lines = [
        "Crie uma fotografia/arte cinematográfica minimalista em 16:9 para thumbnail de YouTube de gameplay.",
        "",
        "### Composição Minimalista Obrigatória (Fiel ao Contexto do Print do Jogo)",
    ]

    if has_face_refs:
        lines.append(
            f"1. **Rosto do Criador na parte ESQUERDA (Ângulo Perfil 3/4 Olhando para a Cena)**: Use as primeiras imagens de referência do rosto do criador para preservar EXATAMENTE seus traços faciais reais, cabelo, barba e identidade com qualidade fotográfica hiper-realista, com a expressão facial: **{expression or 'surpreso'}**. **POSE E ÂNGULO OBRIGATÓRIOS**: Posicione-o no lado ESQUERDO em **ângulo perfil 3/4 virado para a DIREITA** (rosto e ombros girados ~35°–45° em direção ao centro-direita da imagem, reagindo à cena — **NUNCA de frente 100% frontal e NUNCA olhando para a câmera**), com rosto e ombros limpos (sem brilho artificial excessivo) e iluminação natural integrada à cena. **OLHOS 100% ALINHADOS E NATURAIS (NUNCA vesgo/estrábico): ambas as pupilas perfeitamente paralelas e focadas juntas na cena à direita.** **PROIBIDO adicionar acessórios (óculos, headset, fones, chapéus, bonés, joias) ou mãos/braços perto do rosto.**"
        )
    if has_game_frame:
        lines.append(
            "2. **Foco Principal Guiado pelo Contexto do Print (centro-direita) — PRESERVE AO MÁXIMO OS TRAÇOS ORIGINAIS**: Analise o print/frame do jogo fornecido para obter o contexto real da cena e aplique o destaque de acordo com o que realmente existe nele:"
        )
        lines.append(
            "   - **Caso tenha monstro, inimigo ou chefe no print**: destaque esse monstro/inimigo no centro-direita, mantendo FIELMENTE seu design, silhueta, rosto, armadura, armas, proporções e estilo visual característico (NÃO redesenhe nem substitua por outro monstro genérico), com foco nítido, contraste rico e iluminação dramática de recorte (rim light)."
        )
        lines.append(
            "   - **Caso tenha paisagem ou cenário (sem monstro)**: dê o destaque cinematográfico à própria paisagem/cenário, valorizando atmosfera, iluminação dramática, composição e profundidade — **NÃO adicione nem invente nenhum monstro ou inimigo**."
        )
        lines.append(
            "   - **Caso tenha algum objeto ou elemento específico (item, estrutura, portal, NPC, construção, mecanismo, etc.)**: dê destaque cinematográfico fiel a esse objeto/elemento específico no centro-direita, preservando sua aparência original do print com foco nítido e iluminação dramática — **NÃO adicione monstros nem elementos inexistentes**."
        )
        lines.append(
            "3. **Background Cinematográfico 100% LIMPO**: Use o cenário real do print/frame do jogo fornecido com cores ricas e iluminação cinematográfica — aplicando leve profundidade de campo apenas quando houver um elemento em destaque para separar do fundo, ou mantendo nitidez ampla quando o foco for a própria paisagem."
        )
    else:
        lines.append(
            f"2. **Cena / Elemento em Destaque + Background 100% LIMPO**: Crie um cenário cinematográfico fiel à atmosfera de **{game_name}** destacando uma paisagem marcante ou elemento característico do próprio jogo no centro-direita — sem inventar monstros ou criaturas genéricas caso não faça parte do contexto pedido."
        )

    lines.extend(
        [
            "",
            "### PROIBIÇÕES ABSOLUTAS (NÃO PODE APARECER NA IMAGEM)",
            "- **NÃO INVENTE MONSTROS OU ELEMENTOS INEXISTENTES**: Se o print do jogo não possuir monstro, chefe ou inimigo, NÃO adicione, crie ou insira nenhum monstro, criatura ou inimigo na thumbnail. Respeite 100% o contexto real do print.",
            "- **ZERO TEXTO**: NÃO coloque nenhuma letra, palavra, título, número, '#1', logo ou marca d'água em nenhum lugar da imagem (o aplicativo adicionará o selo oficial '#01' no canto superior direito depois).",
            "- **ZERO INTERFACE DE JOGO (HUD)**: Remova 100% das barras de vida/mana/stamina (topo esquerdo), barra de vida e nome de chefe (parte inferior), inventário, ícones e janela de webcam/facecam.",
            "- **ZERO MÃOS OU ARMAS EM PRIMEIRA PESSOA**: Remova completamente as mãos, braços, espadas, facas ou armas do jogador em primeiro plano (cantos inferiores).",
            "- **ZERO SETAS, CÍRCULOS, EMOJIS OU EFEITOS CLICKBAIT**: Nenhuma seta vermelha, contorno neon artificial ou poluição visual.",
        ]
    )

    if extra_style and extra_style.strip():
        lines.append(f"- **Direção extra do criador**: {extra_style.strip()}")

    return "\n".join(lines)


def _load_bold_font(size: int) -> ImageFont.FreeTypeFont | ImageFont.ImageFont:
    """Carrega uma fonte sans-serif bold limpa do Windows (com fallback seguro)."""
    candidates = [
        Path("C:/Windows/Fonts/segoeuib.ttf"),
        Path("C:/Windows/Fonts/arialbd.ttf"),
        Path("C:/Windows/Fonts/calibrib.ttf"),
        Path("C:/Windows/Fonts/DejaVuSans-Bold.ttf"),
    ]
    for font_path in candidates:
        if font_path.is_file():
            try:
                return ImageFont.truetype(str(font_path), size=size)
            except Exception:
                continue
    return ImageFont.load_default()


def draw_episode_badge_option_c(base_image: Image.Image, episode_number: int) -> Image.Image:
    """Desenha o selo fixo Opção C (pílula branca sólida com '#01' escuro) no canto superior direito em 2x supersampling."""
    base = base_image.convert("RGBA")
    scale = 2
    w, h = base.size

    label = f"#{episode_number:02d}"
    font = _load_bold_font(56 * scale)

    # Mede o texto com precisão
    dummy = ImageDraw.Draw(Image.new("RGBA", (10, 10)))
    bbox = dummy.textbbox((0, 0), label, font=font)
    text_w = bbox[2] - bbox[0]
    text_h = bbox[3] - bbox[1]

    pad_x = 34 * scale
    pad_y = 18 * scale
    pill_w = text_w + pad_x * 2
    pill_h = text_h + pad_y * 2
    radius = pill_h // 2

    margin_x = 36 * scale
    margin_y = 32 * scale
    x2 = w * scale - margin_x
    x1 = x2 - pill_w
    y1 = margin_y
    y2 = y1 + pill_h

    # Camada de sombra suave
    shadow_layer = Image.new("RGBA", (w * scale, h * scale), (0, 0, 0, 0))
    s_draw = ImageDraw.Draw(shadow_layer)
    s_draw.rounded_rectangle(
        [x1, y1 + 6 * scale, x2, y2 + 6 * scale],
        radius=radius,
        fill=(0, 0, 0, 140),
    )
    shadow_layer = shadow_layer.filter(ImageFilter.GaussianBlur(radius=12 * scale))

    # Camada da pílula branca sólida + texto escuro centralizado oticamente
    badge_layer = Image.new("RGBA", (w * scale, h * scale), (0, 0, 0, 0))
    b_draw = ImageDraw.Draw(badge_layer)
    b_draw.rounded_rectangle([x1, y1, x2, y2], radius=radius, fill=(255, 255, 255, 255))

    text_x = x1 + (pill_w - text_w) / 2 - bbox[0]
    text_y = y1 + (pill_h - text_h) / 2 - bbox[1]
    b_draw.text((text_x, text_y), label, font=font, fill=(17, 19, 24, 255))

    combined_overlay = Image.alpha_composite(shadow_layer, badge_layer).resize(
        (w, h), resample=Image.Resampling.LANCZOS
    )
    return Image.alpha_composite(base, combined_overlay).convert("RGB")


def save_youtube_ready_thumbnail(
    raw_image: Image.Image,
    output_path: Path | str,
    episode_number: int | None = None,
) -> Path:
    """Redimensiona para 1280x720 (16:9), aplica o selo Opção C e garante tamanho < 2 MB."""
    out = Path(output_path)
    out.parent.mkdir(parents=True, exist_ok=True)

    fitted = ImageOps.fit(
        raw_image.convert("RGB"),
        (YOUTUBE_WIDTH, YOUTUBE_HEIGHT),
        method=Image.Resampling.LANCZOS,
    )
    if episode_number is not None and episode_number > 0:
        fitted = draw_episode_badge_option_c(fitted, episode_number)

    # Tenta PNG se o destino for .png e ficar abaixo de 1.95 MB; caso contrário salva JPEG de alta qualidade
    if out.suffix.lower() == ".png":
        buf = io.BytesIO()
        fitted.save(buf, format="PNG", optimize=True)
        if buf.tell() <= YOUTUBE_MAX_BYTES:
            out.write_bytes(buf.getvalue())
            return out
        # Se PNG exceder 2 MB, salva como .jpg de alta qualidade no mesmo nome
        out = out.with_suffix(".jpg")

    quality = 94
    while quality >= 70:
        buf = io.BytesIO()
        fitted.save(buf, format="JPEG", quality=quality, optimize=True)
        if buf.tell() <= YOUTUBE_MAX_BYTES:
            out.write_bytes(buf.getvalue())
            return out
        quality -= 6

    fitted.save(out, format="JPEG", quality=70, optimize=True)
    return out


def generate_thumbnail(
    api_key: str,
    model: str,
    output_path: Path | str,
    game_name: str,
    episode_number: int,
    thumb_text: str,
    expression: str = "surpreso",
    face_ref_paths: list[str] | None = None,
    game_frame_path: str | None = None,
    extra_style: str | None = None,
    custom_prompt: str | None = None,
) -> dict:
    """Gera a thumbnail usando Gemini Nano Banana (google-genai) com fotos de referência + frame do jogo."""
    if not api_key or not api_key.strip():
        raise ValueError("API Key do Gemini não configurada. Adicione sua chave na aba Configurações.")

    from google import genai
    from google.genai import types

    valid_face_paths = [Path(p) for p in (face_ref_paths or []) if Path(p).is_file()][:5]
    valid_game_frame = Path(game_frame_path) if (game_frame_path and Path(game_frame_path).is_file()) else None

    prompt = build_thumbnail_prompt(
        game_name=game_name,
        episode_number=episode_number,
        thumb_text=thumb_text,
        expression=expression,
        has_face_refs=bool(valid_face_paths),
        has_game_frame=valid_game_frame is not None,
        extra_style=extra_style,
        custom_prompt=custom_prompt,
    )

    contents: list[object] = [prompt]
    opened_images: list[Image.Image] = []
    try:
        for fp in valid_face_paths:
            img = Image.open(fp)
            img.load()
            opened_images.append(img)
            contents.append(img)

        if valid_game_frame is not None:
            gimg = Image.open(valid_game_frame)
            gimg.load()
            opened_images.append(gimg)
            contents.append(gimg)

        client = genai.Client(api_key=api_key.strip())
        config = types.GenerateContentConfig(
            response_modalities=["TEXT", "IMAGE"],
            image_config=types.ImageConfig(aspect_ratio="16:9"),
        )

        response = _call_with_retry(
            lambda: client.models.generate_content(
                model=model.strip(),
                contents=contents,
                config=config,
            )
        )
    finally:
        for img in opened_images:
            try:
                img.close()
            except Exception:
                pass

    generated_pil: Image.Image | None = None
    for part in getattr(response, "parts", None) or []:
        inline = getattr(part, "inline_data", None)
        if inline is not None and getattr(inline, "data", None):
            generated_pil = Image.open(io.BytesIO(inline.data))
            generated_pil.load()
            break
        if hasattr(part, "as_image"):
            try:
                as_img = part.as_image()
                if as_img is not None:
                    if isinstance(as_img, Image.Image):
                        generated_pil = as_img
                    elif hasattr(as_img, "_pil_image") and as_img._pil_image is not None:
                        generated_pil = as_img._pil_image
                    elif hasattr(as_img, "image_bytes") and as_img.image_bytes:
                        generated_pil = Image.open(io.BytesIO(as_img.image_bytes))
                        generated_pil.load()
                    if generated_pil is not None:
                        break
            except Exception:
                pass

    if generated_pil is None:
        raise RuntimeError(
            "O modelo não retornou uma imagem na resposta. Verifique se o modelo selecionado em Configurações suporta geração de imagens (ex: gemini-nano-banana-3 ou gemini-nano-banana-2.1)."
        )

    saved_path = save_youtube_ready_thumbnail(
        generated_pil,
        output_path,
        episode_number=episode_number,
    )
    return {
        "path": str(saved_path),
        "width": YOUTUBE_WIDTH,
        "height": YOUTUBE_HEIGHT,
        "size_bytes": saved_path.stat().st_size,
        "model": model.strip(),
    }
