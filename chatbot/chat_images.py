"""Validation and conversation budgets for images sent with chat messages."""

from __future__ import annotations

import base64
import binascii
from io import BytesIO
from typing import Literal

from anthropic.types import ImageBlockParam
from PIL import Image
from pydantic import BaseModel, Field

MAX_IMAGES = 4
MAX_IMAGE_BYTES = 4 * 1024 * 1024
MAX_TURN_IMAGE_BYTES = 5 * 1024 * 1024
MAX_IMAGE_SIDE = 4096
MAX_CHAT_BODY = 8_000_000  # same as the deployment's /api/chat limit
MAX_CONVERSATION_IMAGE_CHARS = 20 * 1024 * 1024
MAX_CONVERSATION_IMAGES = 20

_FORMATS = {"image/jpeg": "JPEG", "image/png": "PNG", "image/webp": "WEBP", "image/gif": "GIF"}


class ImageInputError(ValueError):
    """A user-facing error that does not include image data."""


class ChatImage(BaseModel):
    media_type: Literal["image/jpeg", "image/png", "image/webp", "image/gif"]
    data: str = Field(min_length=1, max_length=4 * ((MAX_IMAGE_BYTES + 2) // 3))


def image_blocks(images: list[ChatImage]) -> list[ImageBlockParam]:
    blocks: list[ImageBlockParam] = []
    total = 0
    for i, attachment in enumerate(images, 1):
        try:
            content = base64.b64decode(attachment.data, validate=True)
        except (binascii.Error, ValueError):
            raise ImageInputError(f"Image {i} contains invalid base64 data. Attach the file again.") from None
        if not content or len(content) > MAX_IMAGE_BYTES:
            raise ImageInputError(f"Image {i} must be a nonempty file up to 4 MiB.")
        total += len(content)
        if total > MAX_TURN_IMAGE_BYTES:
            raise ImageInputError("Images can total up to 5 MiB per message. Remove or resize an image.")
        try:
            with Image.open(BytesIO(content), formats=tuple(_FORMATS.values())) as image:
                if image.format != _FORMATS[attachment.media_type]:
                    raise ImageInputError(f"Image {i}'s format does not match the file. Export it again and attach it.")
                if max(image.size) > MAX_IMAGE_SIDE:
                    raise ImageInputError(f"Image {i} must be at most {MAX_IMAGE_SIDE} pixels on either side.")
                image.load()
        except ImageInputError:
            raise
        except Image.DecompressionBombError:
            raise ImageInputError(f"Image {i} must be at most {MAX_IMAGE_SIDE} pixels on either side.") from None
        except (OSError, ValueError, SyntaxError, EOFError):
            raise ImageInputError(f"Image {i} could not be read. Attach a valid JPEG, PNG, WebP or GIF.") from None
        blocks.append({"type": "image", "source": {"type": "base64", "media_type": attachment.media_type,
                                                   "data": attachment.data}})
    return blocks


def check_conversation_images(messages: list[dict], images: list[ImageBlockParam]) -> None:
    retained = [block for message in messages if message["role"] == "user"
                for block in message["content"] if block["type"] == "image"]
    count = len(retained) + len(images)
    encoded_size = sum(len(block["source"]["data"]) for block in [*retained, *images])
    if count > MAX_CONVERSATION_IMAGES or encoded_size > MAX_CONVERSATION_IMAGE_CHARS:
        raise ImageInputError("This conversation has reached its image limit. Start a new chat to attach more.")
