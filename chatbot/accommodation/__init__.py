"""Accommodation search & details for Nicosia and worldwide destinations."""

from __future__ import annotations

from chatbot.accommodation import entities as _entities  # noqa: F401 - registers stay entity kind
from chatbot.accommodation.service import AccommodationService

__all__ = ["AccommodationService"]
