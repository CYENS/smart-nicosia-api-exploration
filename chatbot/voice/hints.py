"""Names to listen for: speech recognition mishears place names ("Ana Zagora Street" for
Onasagorou Street), and ElevenLabs' Scribe takes key terms that bias it towards them. The twin
sends Nicosia's best-known streets, squares, gates and districts, in English and Greek, plus the
names on screen right now (the page sends those: what the map shows, what the inspector has open).

Each key term costs a little (live listening: $0.05 an hour; a clip: 20% more), and the service
takes at most 50 characters and five words a term, without < > { } [ ] or a backslash."""

from __future__ import annotations

import re

MAX_HINTS = 50
MAX_PAGE = 20  # the names on screen can't crowd out the city's own

# (English, Greek): the names people ask about most, from the questions and the indexes.
NICOSIA: tuple[tuple[str, str], ...] = (
    ("Ledras Street", "Λήδρας"),
    ("Onasagorou Street", "Ονασαγόρου"),
    ("Makariou Avenue", "Λεωφόρος Μακαρίου"),
    ("Eleftheria Square", "Πλατεία Ελευθερίας"),
    ("Solomou Square", "Πλατεία Σολωμού"),
    ("Faneromeni", "Φανερωμένη"),
    ("Laiki Geitonia", "Λαϊκή Γειτονιά"),
    ("Famagusta Gate", "Πύλη Αμμοχώστου"),
    ("Paphos Gate", "Πύλη Πάφου"),
    ("Ledra Palace", "Λήδρα Πάλας"),
    ("Archbishop Kyprianou", "Αρχιεπισκόπου Κυπριανού"),
    ("Stasikratous Street", "Στασικράτους"),
    ("Evagorou Avenue", "Λεωφόρος Ευαγόρου"),
    ("Rigainis Street", "Ρηγαίνης"),
    ("Grivas Digenis Avenue", "Γρίβα Διγενή"),
    ("Kennedy Square", "Πλατεία Κένεντι"),
    ("Kaimakli", "Καϊμακλί"),
    ("Strovolos", "Στρόβολος"),
    ("Engomi", "Έγκωμη"),
    ("Aglantzia", "Αγλαντζιά"),
    ("Lakatamia", "Λακατάμια"),
    ("Latsia", "Λατσιά"),
    ("Lykavitos", "Λυκαβηττός"),
    ("Pallouriotissa", "Παλλουριώτισσα"),
)
BAD = re.compile(r"[<>{}\[\]\\]")


def usable(term: object) -> str | None:
    """A term as the service takes it, or None."""
    if not isinstance(term, str):
        return None
    term = " ".join(BAD.sub(" ", term).split())
    if not term or len(term) > 50 or len(term.split()) > 5:
        return None
    return term


def hints(language: str | None, on_screen: list[str] | None = None) -> list[str]:
    """The key terms for one listening session or clip: the names on screen first, then the
    city's, in the language listened for (both for Auto), at most MAX_HINTS, no repeats."""
    out: list[str] = []
    seen: set[str] = set()

    def add(term: object) -> None:
        t = usable(term)
        if t and t.lower() not in seen and len(out) < MAX_HINTS:
            seen.add(t.lower())
            out.append(t)

    for name in (on_screen or [])[:MAX_PAGE]:
        add(name)
    for en, el in NICOSIA:
        if language in (None, "", "auto", "en"):
            add(en)
        if language in (None, "", "auto", "el"):
            add(el)
    return out
