import { Layers, RotateCw, Search } from 'lucide-react'
import { useDeferredValue, useState } from 'react'
import type { Recipe, StemSet } from '@/api/client'
import { useSettings, useStemSets } from '@/api/queries'
import { FitChip } from '@/components/Fit'
import { SongName } from '@/components/SongName'
import { useToast } from '@/components/toast'
import { Button, Select, Tooltip } from '@/components/ui'
import { dragAllHint, leftOutWord, splitEmpty, stemCount } from '@/lib/empty'
import { cn, stemColor } from '@/lib/format'
import { useTheme } from '@/lib/theme'
import { stemWord } from '@/state/mix'

interface HistoryViewProps {
  recipes: Recipe[]
  selected: string | null
  onSelect: (set: StemSet | null) => void
  onRerun: (trackPath: string, recipeId: string) => void
  /** Name a song; null gives it its file's name back. Its stem folder and files are renamed. */
  onRename: (set: StemSet, name: string | null) => Promise<unknown>
}

export function HistoryView({ recipes, selected, onSelect, onRerun, onRename }: HistoryViewProps) {
  const theme = useTheme()
  const toast = useToast()
  // The stem folder of the song whose name is being typed over, if any.
  const [renaming, setRenaming] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  const deferred = useDeferredValue(query)
  const { data: sets = [], isFetched } = useStemSets(deferred)
  // A row lists, counts and drags what the song's panel shows: not its empty stems while the
  // setting says so, and not the ones hidden by hand.
  const { data: settings } = useSettings()
  const hideEmpty = Boolean(settings?.hide_empty_stems)

  return (
    <div className="flex h-full min-w-0 flex-1 flex-col">
      <header className="flex items-center gap-3 border-b border-line px-5 py-3">
        <h1 className="m-0 font-display text-[15px] font-semibold">History</h1>
        <label className="relative ml-auto flex items-center">
          <Search size={13} className="pointer-events-none absolute left-2.5 text-faint" />
          <input
            className="input w-[260px] pl-8"
            placeholder="Search tracks"
            aria-label="Search tracks"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
        </label>
      </header>

      {sets.length === 0 ? (
        <div className="grid flex-1 place-items-center p-8 text-center text-muted">
          {isFetched && (query ? `Nothing matches "${query}".` : 'Finished separations show up here, ready to drag again.')}
        </div>
      ) : (
        <ul className="m-0 flex-1 list-none overflow-y-auto px-3 py-3" aria-label="Past separations">
          {sets.map((set) => {
            const stems = splitEmpty(set.stems, hideEmpty)
            return (
            <li
              key={set.directory}
              data-testid="history-row"
              className={cn(
                'group/row row-hover mb-1 flex cursor-pointer items-center gap-3 rounded-[10px] border border-transparent px-3 py-2.5',
                selected === set.directory && '!border-line-strong bg-raised',
              )}
              onClick={() => onSelect(set)}
            >
              <div className="min-w-0 flex-1">
                <div className="flex items-baseline gap-2">
                  <SongName
                    name={set.track_name}
                    source={set.source_exists ? set.track_path : null}
                    className="min-w-0 font-medium"
                    editing={renaming === set.directory}
                    onEditing={(open) => setRenaming((current) => (open ? set.directory : current === set.directory ? null : current))}
                    onRename={(name) => onRename(set, name)}
                    onError={toast.error}
                    hint="The stem folder and its files are renamed too. Empty it for the name of the file."
                    // A click opens the song's stems beside the list, which can move the row:
                    // only once they are open is a double click sure to land twice on the title.
                    doubleClick={selected === set.directory}
                  />
                  {/* Gives way before the song's name does, as in the queue: with the stems
                      panel open in a small window the name would otherwise be squeezed out. */}
                  <span className="min-w-0 shrink-[4] truncate text-[12px] text-faint">
                    {set.recipe_name} · {formatDate(set.created_at)}
                  </span>
                </div>
                <div className="mt-1 flex items-center gap-1 overflow-hidden">
                  {stems.shown.slice(0, 8).map((stem) => (
                    <span key={stem.name} className="chip">
                      <span className="h-1.5 w-1.5 rounded-full" style={{ background: stemColor(stem.name, theme) }} />
                      {stemWord(stem)}
                    </span>
                  ))}
                  {stems.shown.length > 8 && <span className="chip">+{stems.shown.length - 8}</span>}
                </div>
              </div>

              <div className="reveal-on-hover flex-none" onClick={(event) => event.stopPropagation()}>
                {set.source_exists ? (
                  <Select
                    label="Run another recipe"
                    value=""
                    options={recipes.filter((r) => !r.selectable_outputs).map((r) => ({ value: r.id, label: r.name, description: r.outputs.join(', '), trailing: <FitChip fit={r.fit} short /> }))}
                    onChange={(recipeId) => onRerun(set.track_path, recipeId)}
                    className="btn-sm"
                    minWidth={320}
                    renderValue={() => (
                      <span className="flex items-center gap-1.5">
                        <RotateCw size={12} />
                        Run another recipe
                      </span>
                    )}
                  />
                ) : (
                  <Tooltip label="The source file was moved or deleted">
                    <span className="chip">source missing</span>
                  </Tooltip>
                )}
              </div>

              <Tooltip label={dragAllHint(stems.shown.length, stems.hidden.length, leftOutWord(stems.hidden))}>
                <div
                  draggable
                  role="button"
                  tabIndex={0}
                  aria-label={`Drag all stems of ${set.track_name}`}
                  className="btn btn-sm pressable stem-handle stems-handle flex-none"
                  onClick={(event) => event.stopPropagation()}
                  onDragStart={(event) => {
                    event.preventDefault()
                    window.openstems.startDrag(stems.shown.map((s) => s.path))
                  }}
                >
                  <Layers size={13} />
                  {stemCount(stems.shown.length)}
                </div>
              </Tooltip>
              <Button size="sm" variant="ghost" className="hidden">
                Open
              </Button>
            </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}

function formatDate(iso: string): string {
  const date = new Date(iso.replace(/([+-]\d{2})(\d{2})$/, '$1:$2'))
  if (Number.isNaN(date.getTime())) return iso
  return date.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
}
