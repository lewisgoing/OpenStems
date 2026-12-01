# 0030: A stem can be renamed

Date: 2026-11-30. Status: accepted. Not in `PLAN.md`.

## The problem

A stem went by its recipe's name. `every-stem` calls the hi-hats and cymbals that are not
kick or snare "other drums", and a user who hears an open hat there wants the file in the
DAW to say "Open Hat". The only way was to rename the file behind the app's back, which
the app would then lose.

## Decision

A stem takes an optional name of the user's own, `label`, beside the recipe's `name`.

- **`name` stays the stem's identity.** Its colour, its group (`other drums` stays under
  Drums), its peaks file, solo and mute, the hidden choice, mix and clip requests, the
  trimmer's chips and the cache key all go by `name`. Only what people read takes the
  label: the stems panel, History's chips, the quick-drop window's pills, the trimmer's
  chips, and the names of mixes and clips.
- **The file goes by it.** As with a song's name (ADR 0028), the name on the screen is the
  name on the disk: the stem's audio file and MIDI file are renamed through the template's
  `{stem}` (`pipeline/stemname.py`, `set_labels`, `POST /v1/stemsets/labels`). Every move is
  planned and checked first, a file of the new name is never written over, two stems never
  go by one name (case aside), a step that fails undoes the ones before it, and the
  manifest is written last. The audio is not touched; the peaks file keeps its name.
- **One answer to "what is this stem's file called by".** `stem_word` (`domain/stem.py`) is
  the label, else the name. A song rename and a tempo or key retag rebuild a stem's file
  name to find it, so they ask it too; without it a named stem would silently keep the old
  song name or tempo. A second separation into the same folder carries the labels over
  (`_labels` in `pipeline/run.py`, as `_hidden_choices` does) and writes the files by them.
- **Mixes and clips are named by the words.** `mix_label` and `mixLabel` are unchanged:
  their callers pass each stem's word where they passed its name (`mixName` in
  `app/src/state/mix.ts`), so "Open Hat + kick" on the screen is the file's name. Mixes and
  clips made before a rename keep their names, as they do for a song (ADR 0028).
- **What may be typed** is the song name's rule (`clean_name`, `cleanName`, the cases in
  `song_names.json`). Emptied, or its own name typed back, the stem goes by the recipe's.
  A group's name is refused on a part ("drums" for "other drums" would read as the whole
  kit), and so is another stem's.
- **Stems that trade names** in one request (bass takes drums' file name while drums takes
  another) never land on each other: every file first moves aside under a name of its own,
  then takes its new one.
- **One name per row for a screen reader.** Every button of a stem's row (drag, solo,
  mute, hide, its field) says the stem's word, as the quick-drop window's buttons and the
  left-out line under the list do.
- **The way in** is the stem's name inside its drag handle: a double click, or F2 on the
  focused handle (which renames the stem, not the song). The field takes the name's place
  in the 112 px handle, so no button is added at the row's end and every waveform keeps
  its width, with the playheads in one line. No motion: typing follows it.

## Not done

- A group's heading (Drums) cannot be renamed. It is a mix of its parts, named by the
  recipe; a name for it would have to travel with `group` everywhere.
- The quick-drop window shows a stem's name but has no way to change it, as it has no
  song rename.

## Seen

On Windows with the FakeEngine (`pnpm e2e rename`). Nothing here differs on a Mac: the keys
are the same (F2, as for a song) and the files are renamed by the same code, but it has
not been run on one.
