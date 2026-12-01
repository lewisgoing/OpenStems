"""A stem named by the user ("Open Hat" for "other drums"): the files go by the name, the
stem keeps the recipe's, and the name lasts through a song rename, a tempo, a second
separation, mixes and clips."""

from __future__ import annotations

import json
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from openstems.domain.errors import DomainError
from openstems.pipeline.mix import render_mix
from openstems.pipeline.rename import rename_song
from openstems.pipeline.retag import set_analysis
from openstems.pipeline.run import RunOptions, read_manifest, stem_set_from_manifest
from openstems.pipeline.stemname import set_labels
from tests.test_api import all_terminal, client, fake_env, songs, wait_for
from tests.test_producer_features import full_song

__all__ = ["client", "fake_env", "songs"]  # fixtures, used by name


def by_name(manifest: dict) -> dict[str, dict]:
    return {s["name"]: s for s in manifest["stems"]}


def audio_of(folder: Path) -> list[str]:
    return sorted(p.name for p in folder.iterdir() if p.suffix in {".wav", ".mid"})


def test_a_stem_takes_a_name_and_its_files_follow(pipeline, song: Path, tmp_path: Path) -> None:
    result = pipeline.run(song, full_song(), tmp_path / "out", RunOptions(midi_stems=["bass"]))
    folder = Path(result.directory)
    before = (folder / by_name(result.manifest)["bass"]["file"]).read_bytes()
    peaks = by_name(result.manifest)["bass"]["peaks"]

    manifest = set_labels(folder, {"bass": "Sub Bass"})
    bass = by_name(manifest)["bass"]
    assert bass["label"] == "Sub Bass" and bass["name"] == "bass"
    assert bass["file"] == f"{song.stem} - Sub Bass.wav"
    assert bass["midi"] == f"{song.stem} - Sub Bass.mid"
    assert (folder / bass["file"]).read_bytes() == before  # the audio is not touched
    assert (folder / bass["midi"]).is_file()
    assert bass["peaks"] == peaks  # keyed by the stem, not by its name
    assert f"{song.stem} - bass.wav" not in audio_of(folder)
    assert read_manifest(folder) == manifest
    stems = {s.name: s.label for s in stem_set_from_manifest(folder, manifest).stems}  # type: ignore[union-attr]
    assert stems["bass"] == "Sub Bass" and stems["drums"] == ""

    # Only the case changed: the same file, renamed in place.
    manifest = set_labels(folder, {"bass": "sub bass"})
    assert by_name(manifest)["bass"]["file"] == f"{song.stem} - sub bass.wav"
    # Empty, or its own name, gives the recipe's name back.
    manifest = set_labels(folder, {"bass": "bass"})
    assert "label" not in by_name(manifest)["bass"]
    assert by_name(manifest)["bass"]["file"] == f"{song.stem} - bass.wav"
    set_labels(folder, {"bass": "Sub"})
    manifest = set_labels(folder, {"bass": None})
    assert "label" not in by_name(manifest)["bass"]
    assert f"{song.stem} - bass.mid" in audio_of(folder)


def test_names_that_would_clash_are_refused_before_anything_changes(
    pipeline, song: Path, tmp_path: Path
) -> None:
    result = pipeline.run(song, full_song(), tmp_path / "out", RunOptions())
    folder = Path(result.directory)
    files = audio_of(folder)
    with pytest.raises(DomainError, match='already called "drums"'):
        set_labels(folder, {"bass": "Drums"})
    with pytest.raises(DomainError, match='already called "low"'):
        set_labels(folder, {"bass": "Low", "other": "low"})
    with pytest.raises(DomainError, match="not a stem of this song: kazoo"):
        set_labels(folder, {"kazoo": "Kazoo"})
    with pytest.raises(DomainError, match="needs more than dots"):
        set_labels(folder, {"bass": "..."})
    # A file of that name that is not a stem of the set is never written over.
    (folder / f"{song.stem} - Low.wav").write_bytes(b"mine")
    with pytest.raises(DomainError, match="already in the stem folder"):
        set_labels(folder, {"bass": "Low"})
    assert (folder / f"{song.stem} - Low.wav").read_bytes() == b"mine"
    (folder / f"{song.stem} - Low.wav").unlink()
    assert audio_of(folder) == files
    assert "label" not in by_name(read_manifest(folder))["bass"]  # type: ignore[arg-type]
    with pytest.raises(DomainError):
        set_labels(tmp_path, {"bass": "Low"})


def test_a_part_cannot_take_its_groups_name(pipeline, song: Path, tmp_path: Path) -> None:
    result = pipeline.run(song, full_song(), tmp_path / "out", RunOptions())
    folder = Path(result.directory)
    # Bass and other as the parts of one group, "low end", as every-stem's kit is of drums.
    manifest = json.loads((folder / "manifest.json").read_text(encoding="utf-8"))
    for stem in manifest["stems"]:
        if stem["name"] in {"bass", "other"}:
            stem["group"] = "low end"
    (folder / "manifest.json").write_text(json.dumps(manifest), encoding="utf-8")
    with pytest.raises(DomainError, match="name of a group"):
        set_labels(folder, {"other": "Low End"})
    named = set_labels(folder, {"other": "Pad"})
    assert by_name(named)["other"]["file"] == f"{song.stem} - Pad.wav"


def test_stems_that_trade_names_keep_their_own_audio(pipeline, song: Path, tmp_path: Path) -> None:
    result = pipeline.run(song, full_song(), tmp_path / "out", RunOptions())
    folder = Path(result.directory)
    sound = {s["name"]: (folder / s["file"]).read_bytes() for s in result.manifest["stems"]}
    # Bass's new file is drums' file as it is now: a chain, in either order of the stems.
    manifest = set_labels(folder, {"drums": "Low", "bass": "drums"})
    for stem in manifest["stems"]:
        assert (folder / stem["file"]).read_bytes() == sound[stem["name"]], stem["name"]
    # And a swap.
    manifest = set_labels(folder, {"drums": "bass", "bass": "Low"})
    manifest = set_labels(folder, {"drums": "vocals", "vocals": "drums"})
    for stem in manifest["stems"]:
        assert (folder / stem["file"]).read_bytes() == sound[stem["name"]], stem["name"]
    assert len(audio_of(folder)) == len(manifest["stems"])


def test_a_named_stem_follows_a_song_rename_and_a_tempo(
    pipeline, song: Path, tmp_path: Path
) -> None:
    options = RunOptions(naming_template="{track} - {stem} - {bpm}", bpm=120.0)
    result = pipeline.run(song, full_song(), tmp_path / "out", options)
    folder = Path(result.directory)
    set_labels(folder, {"bass": "Sub Bass"})

    moved = rename_song(folder, "Night Drive")
    folder = moved[0].now
    assert by_name(moved[0].manifest)["bass"]["file"] == "Night Drive - Sub Bass - 120.0.wav"
    manifest = set_analysis(folder, {"bpm": 96})
    bpm = manifest["analysis"]["bpm"]
    assert by_name(manifest)["bass"]["file"] == f"Night Drive - Sub Bass - {bpm}.wav"
    assert (folder / f"Night Drive - Sub Bass - {bpm}.wav").is_file()
    # And back to the recipe's name, from the file as it is now.
    manifest = set_labels(folder, {"bass": None})
    assert by_name(manifest)["bass"]["file"] == f"Night Drive - bass - {bpm}.wav"


def test_the_name_stays_when_the_song_is_separated_again(
    pipeline, song: Path, tmp_path: Path
) -> None:
    out = tmp_path / "out"
    first = pipeline.run(song, full_song(), out, RunOptions())
    set_labels(Path(first.directory), {"bass": "Sub Bass"})

    cached = pipeline.run(song, full_song(), out, RunOptions())
    assert cached.cached and {s.name: s.label for s in cached.stems}["bass"] == "Sub Bass"
    again = pipeline.run(song, full_song(), out, RunOptions(force=True))
    assert not again.cached
    bass = by_name(again.manifest)["bass"]
    assert bass["label"] == "Sub Bass" and bass["file"] == f"{song.stem} - Sub Bass.wav"
    assert f"{song.stem} - bass.wav" not in audio_of(Path(again.directory))


def test_mixes_are_named_by_what_the_stems_go_by(pipeline, song: Path, tmp_path: Path) -> None:
    result = pipeline.run(song, full_song(), tmp_path / "out", RunOptions())
    folder = Path(result.directory)
    manifest = set_labels(folder, {"bass": "Sub Bass"})
    stems = by_name(manifest)
    mix = render_mix(folder, [stems["drums"]["file"], stems["bass"]["file"]])
    assert mix["name"] == f"{song.stem} - Sub Bass + drums.wav"  # in the song's stem order
    assert mix["stems"] == ["bass", "drums"]  # still asked for by the recipe's names


# -- through the API ------------------------------------------------------------------


def test_a_stem_is_named_through_the_api(client: TestClient, songs: list[Path]) -> None:
    body = {"path": str(songs[0]), "recipe": "full-song", "options": {}}
    assert client.post("/v1/jobs", json=body).status_code == 200
    job = wait_for(client, all_terminal)[0]
    assert all(s["label"] is None for s in job["stems"])
    directory = job["output_dir"]

    answer = client.post(
        "/v1/stemsets/labels", json={"directory": directory, "stems": {"bass": "Sub Bass"}}
    )
    assert answer.status_code == 200, answer.text
    bass = {s["name"]: s for s in answer.json()["stems"]}["bass"]
    assert bass["label"] == "Sub Bass" and Path(bass["path"]).name.endswith("Sub Bass.wav")
    assert Path(bass["path"]).is_file()
    # The history and the song's row in the queue say the same.
    listed = client.get("/v1/stemsets").json()["stem_sets"][0]
    assert {s["name"]: s["label"] for s in listed["stems"]}["bass"] == "Sub Bass"
    row = client.get(f"/v1/jobs/{job['id']}").json()
    bass = {s["name"]: s for s in row["stems"]}["bass"]
    assert bass["label"] == "Sub Bass" and Path(bass["path"]).is_file()

    clash = client.post(
        "/v1/stemsets/labels", json={"directory": directory, "stems": {"bass": "vocals"}}
    )
    assert clash.status_code == 400 and "already called" in clash.json()["detail"]
    back = client.post(
        "/v1/stemsets/labels", json={"directory": directory, "stems": {"bass": None}}
    )
    assert {s["name"]: s["label"] for s in back.json()["stems"]}["bass"] is None
