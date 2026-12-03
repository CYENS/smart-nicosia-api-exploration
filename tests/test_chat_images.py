from __future__ import annotations

import base64
import json
from io import BytesIO

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from PIL import Image

from chatbot import chat_images
from chatbot.routes import chat
from test_chat_basics import answer, make_agent


def attachment(image_format="PNG", size=(3, 2)):
    with Image.new("RGB", size, "blue") as image, BytesIO() as output:
        image.save(output, image_format)
        data = base64.b64encode(output.getvalue()).decode("ascii")
    return {"media_type": f"image/{image_format.lower()}", "data": data}


def chat_client(*answers):
    fake, agent, conv = make_agent([answer(text) for text in answers])
    app = FastAPI()
    app.state.agent = agent
    app.include_router(chat.router)
    return TestClient(app), fake, conv


def send(client, conv, **body):
    response = client.post("/api/chat", json={"conversation_id": conv.id, **body})
    assert response.status_code == 200
    return [json.loads(line[6:]) for line in response.text.splitlines() if line.startswith("data: ")]


def test_chat_sends_images_keeps_them_for_follow_up_and_replaces_on_edit(monkeypatch):
    monkeypatch.setattr(chat_images, "MAX_CONVERSATION_IMAGES", 1)
    client, fake, conv = chat_client("A screenshot.", "An answer.", "Edited.")
    png = attachment()
    send(client, conv, message="What is shown here?", images=[png])
    question, image = fake.calls[0][-1]["content"]
    assert question["text"].endswith("What is shown here?")
    assert image == {"type": "image", "source": {"type": "base64", **png}}

    send(client, conv, message="Can you elaborate?")
    assert fake.calls[1][0]["content"][-1] == image

    jpeg = attachment("JPEG")
    send(client, conv, replace_turn=0, images=[jpeg])
    assert len(fake.calls[2]) == 1
    question, replacement = fake.calls[2][0]["content"]
    assert question["text"].endswith("Describe the attached image or images.")
    assert replacement == {"type": "image", "source": {"type": "base64", **jpeg}}

    events = send(client, conv, images=[png])
    assert any(event["type"] == "error" and "Start a new chat" in event["message"] for event in events)
    assert len(fake.calls) == 3
    assert conv.messages[0]["content"][-1] == replacement


@pytest.mark.parametrize("image_format", ["JPEG", "PNG", "WEBP", "GIF"])
def test_supported_image_formats(image_format):
    supplied = attachment(image_format)
    assert chat_images.image_blocks([chat_images.ChatImage(**supplied)]) == [
        {"type": "image", "source": {"type": "base64", **supplied}},
    ]


def test_invalid_attachments_return_actionable_errors_without_exposing_data(monkeypatch):
    monkeypatch.setattr(chat_images, "MAX_IMAGE_SIDE", 8)
    client, fake, conv = chat_client()
    png = attachment()
    cases = [
        ([], "Write a message or attach an image"),
        ([{**png, "data": "invalid-data"}], "invalid base64"),
        ([{**png, "media_type": "image/jpeg"}], "format does not match"),
        ([{**png, "media_type": "image/svg+xml"}], "media_type"),
        ([attachment(size=(9, 1))], "at most 8 pixels"),
        ([png] * 5, "at most 4"),
    ]
    for images, expected in cases:
        response = client.post("/api/chat", json={"conversation_id": conv.id, "images": images})
        assert response.status_code == 422
        assert expected in response.text
        assert png["data"] not in response.text
        assert "invalid-data" not in response.text
    assert not fake.calls


def test_chat_caps_decoded_image_bytes_and_the_request_body(monkeypatch):
    client, fake, _ = chat_client()
    png = attachment()
    monkeypatch.setattr(chat_images, "MAX_TURN_IMAGE_BYTES", len(base64.b64decode(png["data"])))
    response = client.post("/api/chat", json={"images": [png, png]})
    assert response.status_code == 422
    assert "up to 5 MiB per message" in response.json()["detail"]

    monkeypatch.setattr(chat, "MAX_CHAT_BODY", 32)
    body = b'{"message": "too long for this test limit"}'
    assert client.post("/api/chat", content=body).status_code == 413
    chunked = client.post("/api/chat", content=iter((body[:24], body[24:])),
                          headers={"Content-Type": "application/json"})
    assert chunked.status_code == 413
    assert "too large" in chunked.json()["detail"]
    assert not fake.calls
