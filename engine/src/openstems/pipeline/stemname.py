"""Give a stem of a song a name of the user's own: "Open Hat" for "other drums".

The name is what people read and what the stem's file (and its MIDI file) is called through
the naming template's ``{stem}``. The stem keeps the recipe's name as ``name`` in the
manifest: its colour, its group, its peaks file and every choice made about it go by that
(ADR 0030). The audio is never touched, and mixes and clips made before keep their names.
"""

from __future__ import annotations

import contextlib
import json
import os
from pathlib import Path
from typing import Any

from openstems.domain.errors import DomainError
from openstems.domain.naming import DEFAULT_TEMPLATE, clean_name, render_name
from openstems.domain.stem import MANIFEST_NAME, stem_word
from openstems.pipeline.retag import tokens_of
from openstems.pipeline.run import read_manifest


def _cleaned(stems: dict[str, dict[str, Any]], labels: dict[str, str | None]) -> dict[str, str]:
    """Each named stem's new label ("" for the recipe's name), checked."""
    unknown = [name for name in labels if name not in stems]
    if unknown:
        raise DomainError(f"not a stem of this song: {unknown[0]}")
    out: dict[str, str] = {}
    for name, typed in labels.items():
        label = clean_name(typed, "a stem's name") or ""
        # Its own name typed back is no name of the user's.
        out[name] = "" if label == name else label
    # A group's name is the whole group's: on a part it would read as all of the kit.
    groups = {str(stem["group"]).lower() for stem in stems.values() if stem.get("group")}
    for label in out.values():
        if label.lower() in groups:
            raise DomainError(f'"{label}" is the name of a group of this song\'s stems')
    words = {
        name: out.get(name, str(stem.get("label") or "")) or name for name, stem in stems.items()
    }
    seen: dict[str, str] = {}
    for name, word in words.items():
        if word.lower() in seen:
            raise DomainError(f'another stem of this song is already called "{word}"')
        seen[word.lower()] = name
    return out


def _moves(manifest: dict[str, Any], directory: Path, labels: dict[str, str]) -> dict[str, str]:
    """Old file name to new, for the stems (and their MIDI) whose word changes. A name is
    the template filled in, then perhaps " (2)" and the extension: what follows is kept."""
    template = str((manifest.get("options") or {}).get("template") or DEFAULT_TEMPLATE)
    tokens = tokens_of(manifest, manifest.get("analysis") or {}, directory)
    moves: dict[str, str] = {}
    for stem in manifest.get("stems", []):
        name = str(stem["name"])
        if name not in labels:
            continue
        was = render_name(template, stem=stem_word(stem), **tokens)
        now = render_name(template, stem=labels[name] or name, **tokens)
        for field in ("file", "midi"):
            file = stem.get(field)
            if file and str(file).startswith(was) and was != now:
                moves[str(file)] = now + str(file)[len(was) :]
    return moves


def _write_manifest(directory: Path, manifest: dict[str, Any]) -> None:
    tmp = directory / (MANIFEST_NAME + ".tmp")
    try:
        tmp.write_text(json.dumps(manifest, indent=2, ensure_ascii=False), encoding="utf-8")
        os.replace(tmp, directory / MANIFEST_NAME)
    except OSError:
        with contextlib.suppress(OSError):
            tmp.unlink(missing_ok=True)
        raise


def set_labels(directory: Path, labels: dict[str, str | None]) -> dict[str, Any]:
    """Name stems of the set in ``directory``: ``labels`` maps a stem's name to the name
    the user gives it, or None (or "") for the recipe's. Stems it does not name stay as
    they are. Their files are renamed and the manifest saved; returns the new manifest.

    Nothing is written over: a file with a new name already in the folder, or two stems
    that would go by one name, stop it before anything changes, and a step that fails
    undoes the ones before it.
    """
    manifest = read_manifest(directory)
    if manifest is None:
        raise DomainError("that folder does not hold a set of stems")
    stems = {str(stem["name"]): stem for stem in manifest.get("stems", [])}
    wanted = _cleaned(stems, labels)
    changed = {
        name: label
        for name, label in wanted.items()
        if str(stems[name].get("label") or "") != label
    }
    if not changed:
        return manifest

    moves = _moves(manifest, directory, changed)
    for was in moves:
        if not (directory / was).is_file():
            raise DomainError(f"{was} is missing from the stem folder")
    # A name that differs only in case is the same file on Windows and on a Mac: it may
    # take its own place.
    taken = {f.lower() for f in os.listdir(directory)} - {was.lower() for was in moves}
    targets = [now.lower() for now in moves.values()]
    if len(set(targets)) != len(targets) or taken & set(targets):
        raise DomainError("a file with the new name is already in the stem folder")

    updated = json.loads(json.dumps(manifest))
    for stem in updated.get("stems", []):
        name = str(stem["name"])
        if name in changed:
            if changed[name]:
                stem["label"] = changed[name]
            else:
                stem.pop("label", None)
        for field in ("file", "midi"):
            if stem.get(field) in moves:
                stem[field] = moves[stem[field]]

    # Every file leaves first, under a name of its own, and then takes its new one: stems
    # that trade names (bass's new file is drums' file now) never land on one another.
    aside = {was: f".{n}.renaming-{was}" for n, was in enumerate(moves)}
    done: list[tuple[Path, Path]] = []
    try:
        for was, temp in aside.items():
            os.replace(directory / was, directory / temp)
            done.append((directory / was, directory / temp))
        for was, now in moves.items():
            os.replace(directory / aside[was], directory / now)
            done.append((directory / aside[was], directory / now))
        _write_manifest(directory, updated)
    except OSError as exc:
        for was_path, now_path in reversed(done):
            with contextlib.suppress(OSError):
                os.replace(now_path, was_path)
        if isinstance(exc, PermissionError):
            raise DomainError(
                "a file of this stem is open in another program, so nothing was renamed. "
                "Close it there and try again."
            ) from exc
        raise DomainError(f"the stem could not be renamed: {exc.strerror or exc}") from exc
    return updated
