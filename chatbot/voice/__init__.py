"""Talking with the twin: a cascade around the normal agent turn. The page endpoints an utterance
and sends it here to be heard as text, asks the turn as usual (with a spoken line in <context>),
and sends the answer back here a sentence at a time to be said. Claude stays the brain, so every
number still comes from a tool. See docs/voice-conversation.md."""

from chatbot.voice.provider import LANGUAGES, Clip, Provider, Transcript, VoiceError, VoiceInfo, iso639_1
from chatbot.voice.service import Voice

__all__ = ["LANGUAGES", "Clip", "Provider", "Transcript", "Voice", "VoiceError", "VoiceInfo", "iso639_1"]
