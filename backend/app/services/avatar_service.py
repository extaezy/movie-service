import logging
from io import BytesIO
from uuid import UUID, uuid4

from fastapi import HTTPException
from PIL import Image, ImageOps, UnidentifiedImageError

from app.db.settings import BASE_DIR

AVATAR_DIRECTORY = BASE_DIR / "uploads" / "avatars"
AVATAR_MAX_BYTES = 5 * 1024 * 1024
logger = logging.getLogger(__name__)


def save_avatar(data: bytes) -> tuple[str, str]:
    try:
        with Image.open(BytesIO(data)) as original:
            if original.format not in {"JPEG", "PNG", "WEBP"}:
                raise ValueError("Unsupported image format")
            if original.width * original.height > 16_000_000:
                raise ValueError("Image resolution exceeds limit")
            original.verify()
        with Image.open(BytesIO(data)) as original:
            image = ImageOps.exif_transpose(original).convert("RGB")
            image.thumbnail((512, 512))
            output = BytesIO()
            image.save(output, format="JPEG", quality=85)
    except (UnidentifiedImageError, ValueError, OSError, Image.DecompressionBombError):
        raise HTTPException(
            422, "Выберите корректное изображение JPEG, PNG или WebP до 16 Мп"
        ) from None
    avatar_id = str(uuid4())
    try:
        AVATAR_DIRECTORY.mkdir(parents=True, exist_ok=True)
        (AVATAR_DIRECTORY / f"{avatar_id}.jpg").write_bytes(output.getvalue())
    except OSError:
        raise HTTPException(503, "Не удалось сохранить фотографию") from None
    return avatar_id, f"/users/avatars/{avatar_id}"


def remove_avatar(url: str | None) -> None:
    if not url or not url.startswith("/users/avatars/"):
        return
    try:
        avatar_id = UUID(url.removeprefix("/users/avatars/"))
        (AVATAR_DIRECTORY / f"{avatar_id}.jpg").unlink(missing_ok=True)
    except ValueError:
        return
    except OSError:
        logger.warning("Could not remove an obsolete avatar")
