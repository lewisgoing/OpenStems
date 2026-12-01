import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { mixName } from '@/state/mix'
import userEvent from '@testing-library/user-event'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Job, Link, Model, Recipe, StemFile, SystemInfo } from '@/api/client'
import { DropOverlay } from '@/components/DropOverlay'
import { StemsPanel } from '@/components/StemsPanel'
import { ToastProvider, useToast } from '@/components/toast'
import { CommitInput, ProgressBar, Segmented, TooltipProvider } from '@/components/ui'
import { dragAllHint, hideChoice, isLeftOut, leftOutWord, splitEmpty, stemCount } from '@/lib/empty'
import { dragSource } from '@/lib/sourcedrag'
import { SelectionProvider } from '@/state/selection'
import { SORT_KEY, loadSort, matchesSearch, searchTerms, sortQueue } from '@/lib/queuesort'
import { QueueView } from '@/views/QueueView'
import { bridge } from './setup'

const setAnalysis = { job: { mutateAsync: vi.fn() }, stemSet: { mutateAsync: vi.fn() } }
const setHidden = { mutateAsync: vi.fn(async (_change: { directory: string; stems: Record<string, boolean | null> }) => ({}) as never) }
const setLabels = { mutateAsync: vi.fn(async (_change: { directory: string; stems: Record<string, string | null> }) => ({}) as never) }
const rename = { job: { mutateAsync: vi.fn(async (_change: { id: string; name: string | null }) => undefined) }, stemSet: { mutateAsync: vi.fn(async (_change: { directory: string; name: string | null }) => undefined) } }
const actions = {
  startAll: { mutate: vi.fn() },
  start: { mutate: vi.fn() },
  cancel: { mutate: vi.fn() },
  retry: { mutate: vi.fn() },
  remove: { mutate: vi.fn() },
  reorder: { mutate: vi.fn() },
  clearFinished: { mutate: vi.fn() },
}
let jobs: Job[] = []

let links: Link[] = []
let system: Partial<SystemInfo> | undefined
const linkActions = { add: { mutate: vi.fn() }, retry: { mutate: vi.fn() }, remove: { mutate: vi.fn() } }
const MIX_PATH = 'D:\\out\\Song\\full-song\\Mixes\\Song - no vocals.wav'
const createMix = { mutateAsync: vi.fn(async (_paths: string[]) => ({ path: MIX_PATH })) }
const link = (patch: Partial<Link>): Link => ({
  id: 'l1',
  url: 'https://www.youtube.com/watch?v=abc',
  name: 'youtube.com',
  state: 'resolving',
  progress: 0,
  error: null,
  created_at: 0,
  ...patch,
})

vi.mock('@/api/queries', () => ({
  keys: { jobs: ['jobs'] },
  useJobs: () => ({ data: jobs }),
  useJobActions: () => actions,
  useSetAnalysis: () => setAnalysis,
  useSetHidden: () => setHidden,
  useSetLabels: () => setLabels,
  useRename: () => rename,
  useLinks: () => ({ data: links }),
  useLinkActions: () => linkActions,
  useCreateMix: () => createMix,
  useSystem: () => ({ data: system }),
  useSettings: () => ({ data: engineSettings }),
  usePatchSettings: () => ({ mutate: vi.fn() }),
}))
vi.mock('@/api/engine', () => ({
  useEngine: () => ({ api: {}, connection: { baseUrl: 'http://127.0.0.1:1', token: 't' } }),
}))
vi.mock('@/components/Waveform', () => ({
  Waveform: ({ label }: { label: string }) => <div data-testid="waveform">{label}</div>,
  useSharedGain: () => 1,
}))

/** What the engine's settings are read as. A test may add to it and must take it back. */
const engineSettings: Record<string, unknown> = { output_format: 'wav32f' }

const stem = (name: string): StemFile => ({
  name,
  empty: false,
  file: `Song - ${name}.wav`,
  path: `D:\\out\\Song\\full-song\\Song - ${name}.wav`,
  peaks: `D:\\out\\Song\\full-song\\.peaks\\${name}.json`,
  samples: 88200,
  sample_rate: 44100,
  start: 0,
})

const job = (patch: Partial<Job>): Job => ({
  id: 'j1',
  track_path: 'C:\\in\\Song.mp3',
  track_name: 'Song',
  recipe_id: 'full-song',
  recipe_name: 'Full song',
  quality: 'balanced',
  state: 'queued',
  progress: 0,
  message: '',
  error: null,
  cached: false,
  output_dir: null,
  options: {},
  stems: [],
  analysis: {},
  queue_position: 0,
  held: false,
  created_at: 0,
  started_at: null,
  finished_at: null,
  notes: [],
  ...patch,
})

const settings = {
  default_recipe: 'full-song',
  default_quality: 'balanced',
  sum_to_mix: false,
} as Parameters<typeof SelectionProvider>[0]['settings']

function wrap(children: ReactNode) {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <TooltipProvider>
        <ToastProvider>
          <SelectionProvider settings={settings}>{children}</SelectionProvider>
        </ToastProvider>
      </TooltipProvider>
    </QueryClientProvider>,
  )
}

beforeEach(() => {
  vi.clearAllMocks()
  jobs = []
  links = []
  system = undefined
})

describe('QueueView', () => {
  // These are about the rows, not their order: the list is pinned to the order songs run in.
  beforeEach(() => localStorage.setItem(SORT_KEY, 'run'))
  const view = (onSelect = vi.fn(), onAddFiles = vi.fn()) =>
    wrap(
      <QueueView recipes={[]} models={[]} selectedJob={null} onSelect={onSelect} onAddFiles={onAddFiles} onPasteLink={onPasteLink} />,
    )
  const onPasteLink = vi.fn()

  it('has a Paste link button beside Add files', async () => {
    view()
    await userEvent.click(screen.getByRole('button', { name: 'Paste link' }))
    expect(onPasteLink).toHaveBeenCalledTimes(1)
  })

  it('shows a song being fetched from a link after the jobs, and cancels it', async () => {
    jobs = [job({ state: 'running', progress: 0.5 })]
    links = [link({ name: 'Night Drive', state: 'downloading', progress: 0.37 })]
    view()
    expect(screen.getByText('Queue').parentElement).toHaveTextContent('Queue 2')
    const row = screen.getByTestId('link-row')
    expect(row.previousElementSibling).toHaveAttribute('data-testid', 'job-row')
    expect(within(row).getByText('Night Drive')).toBeInTheDocument()
    expect(within(row).getByTestId('link-status')).toHaveTextContent('Fetching from youtube.com')
    expect(within(row).getByText('37%')).toBeInTheDocument()
    expect(within(row).getByRole('progressbar')).toHaveAttribute('aria-valuenow', '37')
    await userEvent.click(within(row).getByRole('button', { name: 'Cancel' }))
    expect(linkActions.remove.mutate).toHaveBeenCalledWith('l1', expect.anything())
  })

  it('keeps a fetch that failed, with the reason, to try again or dismiss', async () => {
    links = [link({ state: 'failed', error: 'This link is a playlist of 12 songs. Paste the link to one song.' })]
    view()
    const row = screen.getByTestId('link-row')
    expect(screen.queryByRole('heading', { name: 'Drop audio or video here' })).not.toBeInTheDocument()
    expect(within(row).getByTestId('link-status')).toHaveTextContent('playlist of 12 songs')
    expect(within(row).queryByRole('progressbar')).not.toBeInTheDocument()
    await userEvent.click(within(row).getByRole('button', { name: 'Try again' }))
    expect(linkActions.retry.mutate).toHaveBeenCalledWith('l1', expect.anything())
    await userEvent.click(within(row).getByRole('button', { name: 'Dismiss' }))
    expect(linkActions.remove.mutate).toHaveBeenCalledWith('l1', expect.anything())
  })

  it('shows the drop hint when the queue is empty', () => {
    view()
    expect(screen.getByRole('heading', { name: 'Drop audio or video here' })).toBeInTheDocument()
  })

  it('shows progress and a cancel button for a running job', async () => {
    jobs = [job({ state: 'running', progress: 0.42, message: 'BS-RoFormer SW' })]
    view()
    const row = screen.getByTestId('job-row')
    expect(within(row).getByText('42%')).toBeInTheDocument()
    expect(within(row).getByTestId('job-status')).toHaveTextContent('BS-RoFormer SW')
    expect(within(row).getByRole('progressbar')).toHaveAttribute('aria-valuenow', '42')
    await userEvent.click(within(row).getByRole('button', { name: 'Cancel' }))
    expect(actions.cancel.mutate).toHaveBeenCalledWith('j1', expect.anything())
  })

  it('shows the error and a retry button for a failed job', async () => {
    jobs = [job({ state: 'failed', error: 'cannot decode Song.mp3' })]
    view()
    expect(screen.getByTestId('job-status')).toHaveTextContent('cannot decode Song.mp3')
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }))
    expect(actions.retry.mutate).toHaveBeenCalledWith('j1', expect.anything())
  })

  it('drags every stem of a finished job and opens it on click', async () => {
    const stems = ['vocals', 'drums', 'bass'].map(stem)
    const done = job({ state: 'done', progress: 1, stems, output_dir: 'D:\\out\\Song\\full-song' })
    jobs = [done]
    const onSelect = vi.fn()
    view(onSelect)
    fireEvent.dragStart(screen.getByRole('button', { name: 'Drag all stems of Song' }))
    expect(bridge.startDrag).toHaveBeenCalledWith(stems.map((s) => s.path))
    await userEvent.click(screen.getByTestId('job-row'))
    expect(onSelect).toHaveBeenCalledWith(done)
  })

  it('drags the original song by its title, before and after separation', async () => {
    const onSelect = vi.fn()
    jobs = [job({ id: 'q', track_path: 'D:/out/_links/Song.m4a' })]
    view(onSelect)
    const title = screen.getByRole('button', { name: 'Drag the original file of Song' })
    fireEvent.dragStart(title)
    expect(bridge.startDrag).toHaveBeenLastCalledWith(['D:/out/_links/Song.m4a'])
    // A click on the title still opens the job.
    await userEvent.click(title)
    expect(onSelect).toHaveBeenCalled()
  })

  it('shows a song that waits for Start, and starts all of them or one', () => {
    jobs = [job({ id: 'a', held: true }), job({ id: 'b', held: true }), job({ id: 'c' })]
    view()
    const rows = screen.getAllByTestId('job-row')
    expect(within(rows[0]!).getByTestId('job-status')).toHaveTextContent('Ready to start')
    expect(within(rows[2]!).getByTestId('job-status')).toHaveTextContent('Queued, up next')
    fireEvent.click(screen.getByRole('button', { name: 'Start 2 songs' }))
    expect(actions.startAll.mutate).toHaveBeenCalled()
    fireEvent.click(within(rows[1]!).getByRole('button', { name: 'Start this one' }))
    expect(actions.start.mutate).toHaveBeenCalledWith('b', expect.anything())
    expect(within(rows[2]!).queryByRole('button', { name: 'Start this one' })).not.toBeInTheDocument()
  })

  it('says when a result came from the cache and where a job is in the queue', () => {
    jobs = [
      job({ id: 'a', state: 'done', cached: true }),
      job({ id: 'b', state: 'queued', queue_position: 0 }),
      job({ id: 'c', state: 'queued', queue_position: 1 }),
    ]
    view()
    const [first, second, third] = screen.getAllByTestId('job-status')
    expect(first).toHaveTextContent('Done, from the cache')
    expect(second).toHaveTextContent('Queued, up next')
    expect(third).toHaveTextContent('Queued, 1 ahead')
  })

  it('shows what did not go as planned in a job, under its status', () => {
    jobs = [job({ id: 'a', state: 'done', notes: ['BS-RoFormer SW ran on the CPU: not enough GPU memory'] }), job({ id: 'b', state: 'done' })]
    view()
    const [first, second] = screen.getAllByTestId('job-row')
    expect(within(first!).getByRole('note')).toHaveTextContent('BS-RoFormer SW ran on the CPU: not enough GPU memory')
    expect(within(first!).getByTestId('job-status')).toHaveTextContent('Done')
    expect(within(second!).queryByRole('note')).not.toBeInTheDocument()
  })

  describe('a recipe and this machine', () => {
    const recipe = (patch: Partial<Recipe>): Recipe =>
      ({
        id: 'full-song',
        name: 'Full song',
        description: '',
        outputs: ['vocals', 'drums'],
        use_case: 'Full song',
        experimental: false,
        missing_models: [],
        download_bytes: 0,
        selectable_outputs: false,
        supports_sum_to_mix: false,
        fit: 'fits',
        fit_model: 'sw',
        memory_gb: 3.8,
        ...patch,
      }) as Recipe
    const leap = { id: 'leap', name: 'BS-RoFormer Leap Xe', bytes: 1, status: 'installed', stems: ['vocals'], fit: 'no', memory_gb: 7.2 } as unknown as Model
    const best = recipe({ id: 'best', name: 'Best vocals', fit: 'no', fit_model: 'leap', memory_gb: 7.2 })
    const bar = (recipes: Recipe[], onAddFiles = vi.fn()) =>
      wrap(<QueueView recipes={recipes} models={[leap]} selectedJob={null} onSelect={vi.fn()} onAddFiles={onAddFiles} onPasteLink={vi.fn()} />)

    beforeEach(() => {
      system = { cuda_available: true, gpu_backend: 'cuda', memory_budget_gb: 6, memory_gb: 6, memory_overridden: false }
    })

    it('shows no mark when the recipe fits', () => {
      bar([recipe({})])
      expect(screen.queryByTestId('recipe-fit')).not.toBeInTheDocument()
    })

    it('marks a tight recipe without a warning colour', () => {
      bar([recipe({ fit: 'tight' })])
      const chip = screen.getByTestId('recipe-fit')
      expect(chip).toHaveTextContent('tight fit')
      expect(chip.className).not.toMatch(/warn|danger/)
    })

    it('marks a recipe that is too large, names the model in the list, and still takes files', async () => {
      localStorage.setItem('openstems.selection.v1', JSON.stringify({ target: 'best' }))
      const onAddFiles = vi.fn()
      bar([best, recipe({})], onAddFiles)
      expect(screen.getByTestId('recipe-fit')).toHaveTextContent('too large for this PC')
      fireEvent.change(screen.getByTestId('file-input'), { target: { files: [new File(['x'], 'a.mp3')] } })
      expect(onAddFiles).toHaveBeenCalledTimes(1)

      await userEvent.click(screen.getByRole('combobox', { name: 'Recipe' }))
      const option = await screen.findByRole('option', { name: /Best vocals/ })
      const mark = within(option).getByTestId('fit-chip')
      expect(mark).toHaveTextContent('too large')
      expect(mark).toHaveAttribute(
        'title',
        'BS-RoFormer Leap Xe needs about 7.2 GB. This PC has about 6.0 GB of VRAM for a model. It may not fit. If it does not, it runs on the CPU, which is much slower.',
      )
      expect(within(await screen.findByRole('option', { name: /Full song/ })).queryByTestId('fit-chip')).not.toBeInTheDocument()
      // The single model is in the list too, with its own mark.
      expect(within(await screen.findByRole('option', { name: /BS-RoFormer Leap Xe/ })).getByTestId('fit-chip')).toHaveTextContent('too large')
    })

    it('starts on a recipe that fits when the default does not', () => {
      render(
        <QueryClientProvider client={new QueryClient()}>
          <TooltipProvider>
            <ToastProvider>
              <SelectionProvider settings={{ ...settings, default_recipe: 'best' }} recipes={[best, recipe({})]}>
                <QueueView recipes={[best, recipe({})]} models={[leap]} selectedJob={null} onSelect={vi.fn()} onAddFiles={vi.fn()} onPasteLink={vi.fn()} />
              </SelectionProvider>
            </ToastProvider>
          </TooltipProvider>
        </QueryClientProvider>,
      )
      expect(screen.getByRole('combobox', { name: 'Recipe' })).toHaveTextContent('Full song')
      expect(screen.queryByTestId('recipe-fit')).not.toBeInTheDocument()
    })
  })

  it('reorders queued jobs by dragging one onto another', () => {
    jobs = [job({ id: 'a' }), job({ id: 'b', track_name: 'Second' }), job({ id: 'c', track_name: 'Third' })]
    view()
    const rows = screen.getAllByTestId('job-row')
    const dataTransfer = { types: ['application/x-openstems-job'], setData: vi.fn(), effectAllowed: '' }
    fireEvent.dragStart(screen.getByRole('button', { name: 'Reorder Third' }), { dataTransfer })
    fireEvent.dragOver(rows[0]!, { dataTransfer })
    fireEvent.drop(rows[0]!, { dataTransfer })
    expect(actions.reorder.mutate).toHaveBeenCalledWith(['c', 'a', 'b'], expect.anything())
  })
})

const onDrop = vi.fn()
function dropFiles(...names: string[]): void {
  const files = names.map((name) => new File(['x'], name))
  const event = new Event('drop', { bubbles: true, cancelable: true })
  Object.defineProperty(event, 'dataTransfer', { value: { types: ['Files'], files } })
  act(() => {
    window.dispatchEvent(event)
  })
}

describe('the order and search of the queue, as plain functions', () => {
  const rows = [
    { name: 'beta 10', created_at: 1 },
    { name: 'Alpha', created_at: 3 },
    { name: 'beta 9', created_at: 2 },
  ]
  const names = (sort: Parameters<typeof sortQueue>[1]) => sortQueue(rows, sort).map((row) => row.name)

  it('puts the newest first, the oldest first, by name, or leaves the order songs run in', () => {
    expect(names('newest')).toEqual(['Alpha', 'beta 9', 'beta 10'])
    expect(names('oldest')).toEqual(['beta 10', 'beta 9', 'Alpha'])
    // Case does not count, and 9 comes before 10.
    expect(names('name')).toEqual(['Alpha', 'beta 9', 'beta 10'])
    expect(names('run')).toEqual(['beta 10', 'Alpha', 'beta 9'])
    expect(rows.map((row) => row.name)).toEqual(['beta 10', 'Alpha', 'beta 9'])
  })

  it('counts the later of two songs added in the same instant as the newer', () => {
    const same = [
      { name: 'a', created_at: 5 },
      { name: 'b', created_at: 5 },
    ]
    expect(sortQueue(same, 'newest').map((row) => row.name)).toEqual(['b', 'a'])
    expect(sortQueue(same, 'oldest').map((row) => row.name)).toEqual(['a', 'b'])
  })

  it('finds every word of a search, in any order, whatever the case or the accents', () => {
    expect(matchesSearch(searchTerms(''), 'Song')).toBe(true)
    expect(matchesSearch(searchTerms('  '), 'Song')).toBe(true)
    expect(matchesSearch(searchTerms('drive NIGHT'), 'Night Drive', 'Full song')).toBe(true)
    expect(matchesSearch(searchTerms('night full'), 'Night Drive', 'Full song')).toBe(true)
    expect(matchesSearch(searchTerms('night vocals'), 'Night Drive', 'Full song')).toBe(false)
    expect(matchesSearch(searchTerms('beyonce'), 'Beyoncé - Halo')).toBe(true)
    expect(matchesSearch(searchTerms('x'), null, undefined)).toBe(false)
  })

  it('starts on the newest first and keeps a pick, ignoring one it does not know', () => {
    expect(loadSort()).toBe('newest')
    localStorage.setItem(SORT_KEY, 'name')
    expect(loadSort()).toBe('name')
    localStorage.setItem(SORT_KEY, 'sideways')
    expect(loadSort()).toBe('newest')
  })
})

describe('QueueView: order and search', () => {
  const view = () =>
    wrap(<QueueView recipes={[]} models={[]} selectedJob={null} onSelect={vi.fn()} onAddFiles={vi.fn()} onPasteLink={vi.fn()} />)
  const titles = () => screen.getAllByTestId(/^(job|link)-row$/).map((row) => row.querySelector('.font-medium')?.textContent)
  const three = () => [
    job({ id: 'a', track_name: 'Cello', created_at: 10, state: 'done' }),
    job({ id: 'b', track_name: 'Bells', created_at: 20, queue_position: 0 }),
    job({ id: 'c', track_name: 'Anthem', created_at: 30, queue_position: 1, recipe_name: 'Drum kit' }),
  ]
  const pick = async (name: string) => {
    await userEvent.click(screen.getByRole('combobox', { name: 'Sort the queue' }))
    await userEvent.click(await screen.findByRole('option', { name: new RegExp(`^${name}`) }))
  }

  it('shows the newest song first unless another order is picked, and remembers the pick', async () => {
    jobs = three()
    links = [link({ name: 'Night Drive', state: 'downloading', created_at: 40 })]
    const first = view()
    // The song still being fetched was added last, so it leads.
    expect(titles()).toEqual(['Night Drive', 'Anthem', 'Bells', 'Cello'])
    expect(screen.getByRole('combobox', { name: 'Sort the queue' })).toHaveTextContent('Newest')

    await pick('Oldest')
    expect(titles()).toEqual(['Cello', 'Bells', 'Anthem', 'Night Drive'])
    await pick('Name')
    expect(titles()).toEqual(['Anthem', 'Bells', 'Cello', 'Night Drive'])
    expect(localStorage.getItem(SORT_KEY)).toBe('name')

    first.unmount()
    view()
    expect(titles()).toEqual(['Anthem', 'Bells', 'Cello', 'Night Drive'])
  })

  it('lets a waiting song be dragged only in the order songs run in', async () => {
    jobs = three()
    view()
    expect(screen.queryByRole('button', { name: 'Reorder Bells' })).not.toBeInTheDocument()
    await pick('Run order')
    expect(titles()).toEqual(['Cello', 'Bells', 'Anthem'])
    expect(screen.getByRole('button', { name: 'Reorder Bells' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Reorder Anthem' })).toBeInTheDocument()
    // The menu's moves are about the order songs run in, and stay in every order.
    await pick('Newest')
    fireEvent.contextMenu(screen.getAllByTestId('job-row')[0]!)
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Move to the top' }))
    expect(actions.reorder.mutate).toHaveBeenCalledWith(['c', 'b'], expect.anything())
  })

  it('narrows the list to what the search finds, by song or recipe, and says how many', async () => {
    jobs = three()
    links = [link({ name: 'Night Drive', state: 'downloading', created_at: 40 })]
    view()
    const search = screen.getByRole('textbox', { name: 'Search the queue' })
    expect(screen.getByTestId('queue-count')).toHaveTextContent(/^4$/)

    await userEvent.type(search, 'LL')
    expect(titles()).toEqual(['Bells', 'Cello'])
    expect(screen.getByTestId('queue-count')).toHaveTextContent('2 of 4')

    await userEvent.clear(search)
    await userEvent.type(search, 'drum kit')
    expect(titles()).toEqual(['Anthem'])

    // A song being fetched is found by its name or its address.
    await userEvent.clear(search)
    await userEvent.type(search, 'youtube')
    expect(titles()).toEqual(['Night Drive'])

    await userEvent.click(screen.getByRole('button', { name: 'Clear the search' }))
    expect(search).toHaveValue('')
    expect(search).toHaveFocus()
    expect(titles()).toHaveLength(4)
  })

  it('says when nothing matches, and Escape empties the search and then leaves it', async () => {
    jobs = three()
    view()
    const search = screen.getByRole('textbox', { name: 'Search the queue' })
    await userEvent.type(search, 'zzz')
    expect(screen.getByTestId('queue-no-match')).toHaveTextContent('Nothing in the queue matches "zzz".')
    expect(screen.queryByTestId('job-row')).not.toBeInTheDocument()
    // The queue is not empty: the drop hint stays away and Start and Clear stay.
    expect(screen.queryByRole('heading', { name: 'Drop audio or video here' })).not.toBeInTheDocument()

    await userEvent.keyboard('{Escape}')
    expect(search).toHaveValue('')
    expect(search).toHaveFocus()
    expect(screen.getAllByTestId('job-row')).toHaveLength(3)
    await userEvent.keyboard('{Escape}')
    expect(search).not.toHaveFocus()
  })

  it('goes to the search on Ctrl+F, not while the trimmer covers the queue', () => {
    jobs = three()
    const shown = view()
    const search = screen.getByRole('textbox', { name: 'Search the queue' })
    fireEvent.keyDown(window, { key: 'f', ctrlKey: true })
    expect(search).toHaveFocus()
    search.blur()
    shown.unmount()

    wrap(<QueueView recipes={[]} models={[]} selectedJob={null} onSelect={vi.fn()} onAddFiles={vi.fn()} onPasteLink={vi.fn()} covered />)
    fireEvent.keyDown(window, { key: 'f', ctrlKey: true })
    expect(screen.getByRole('textbox', { name: 'Search the queue' })).not.toHaveFocus()
  })

  it('brings a new song in, and not one that a search brings back', async () => {
    jobs = three()
    view()
    const search = screen.getByRole('textbox', { name: 'Search the queue' })
    expect(screen.getAllByTestId('job-row')[0]).toHaveClass('row-enter')
    await userEvent.type(search, 'anthem')
    await userEvent.clear(search)
    const rows = screen.getAllByTestId('job-row')
    expect(rows).toHaveLength(3)
    // Anthem never left; the two the search hid are back without the entrance.
    expect(rows[0]).toHaveClass('row-enter')
    expect(rows[1]).not.toHaveClass('row-enter')
    expect(rows[2]).not.toHaveClass('row-enter')
  })
})

describe('StemsPanel', () => {
  const stems = ['vocals', 'drums', 'bass'].map(stem)
  const panel = () =>
    wrap(
      <StemsPanel title="Song" subtitle="Full song" directory="D:\\out\\Song\\full-song" stems={stems} analysis={{ bpm: 127.6, key: 'A minor' }} onClose={vi.fn()} />,
    )

  it('says under the title when a model ran on the CPU, and nothing otherwise', () => {
    panel()
    expect(screen.queryByRole('note')).not.toBeInTheDocument()
    cleanup()
    wrap(<StemsPanel title="Song" subtitle="Full song" directory="D:\\out" stems={stems} notes={['BS-RoFormer SW ran on the CPU: not enough GPU memory']} onClose={vi.fn()} />)
    expect(screen.getByRole('note')).toHaveTextContent('BS-RoFormer SW ran on the CPU: not enough GPU memory')
  })

  it('lists a row and waveform per stem, with tempo and key', () => {
    panel()
    expect(screen.getAllByTestId('stem-row')).toHaveLength(3)
    expect(screen.getAllByTestId('waveform')).toHaveLength(3)
    // In fields, so that a wrong figure can be typed over.
    expect(screen.getByLabelText<HTMLInputElement>('Tempo in BPM').value).toBe('127.6')
    expect(screen.getByLabelText<HTMLInputElement>('Key').value).toBe('A minor')
  })

  it('drags one stem or all of them as real file paths', () => {
    panel()
    fireEvent.dragStart(screen.getByRole('button', { name: 'Drag drums' }))
    expect(bridge.startDrag).toHaveBeenLastCalledWith([stems[1]!.path])
    fireEvent.dragStart(screen.getByRole('button', { name: 'Drag all stems' }))
    expect(bridge.startDrag).toHaveBeenLastCalledWith(stems.map((s) => s.path))
  })

  it('drags the original song by its title, and keeps a plain title without one', () => {
    wrap(<StemsPanel title="Song" source={'C:/in/Song.webm'} subtitle="Full song" directory="D:/out" stems={stems} onClose={vi.fn()} />)
    const title = screen.getByRole('button', { name: 'Drag the original file of Song' })
    expect(title.closest('h2')).toHaveTextContent('Song')
    fireEvent.dragStart(title)
    expect(bridge.startDrag).toHaveBeenLastCalledWith(['C:/in/Song.webm'])
    cleanup()
    panel()
    expect(screen.queryByTestId('drag-source')).not.toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Song' })).toBeInTheDocument()
  })

  it('does not queue the original again when its drag is let go over the window', () => {
    render(<DropOverlay onDrop={onDrop} label="Full song" />)
    dragSource({ preventDefault: vi.fn() }, 'C:/in/Song.mp3')
    dropFiles('Song.mp3')
    expect(onDrop).not.toHaveBeenCalled()
    // Once that drag is over, the same file dropped from outside is a song to separate.
    dropFiles('Song.mp3')
    expect(onDrop).toHaveBeenCalledTimes(1)
    dragSource({ preventDefault: vi.fn() }, 'C:/in/Song.mp3')
    act(() => {
      window.dispatchEvent(new MouseEvent('pointermove', { buttons: 0 }))
    })
    dropFiles('Song.mp3')
    expect(onDrop).toHaveBeenCalledTimes(2)
  })

  it('toggles solo and mute per stem', async () => {
    panel()
    const solo = screen.getByRole('button', { name: 'Solo vocals' })
    const mute = screen.getByRole('button', { name: 'Mute drums' })
    expect(solo).toHaveAttribute('aria-pressed', 'false')
    await userEvent.click(solo)
    await userEvent.click(mute)
    expect(solo).toHaveAttribute('aria-pressed', 'true')
    expect(mute).toHaveAttribute('aria-pressed', 'true')
    // Soloing another stem replaces the first solo.
    await userEvent.click(screen.getByRole('button', { name: 'Solo bass' }))
    expect(solo).toHaveAttribute('aria-pressed', 'false')
  })

  it('reveals the folder in Explorer', async () => {
    panel()
    await userEvent.click(screen.getByRole('button', { name: 'Reveal in Explorer' }))
    expect(bridge.revealInExplorer).toHaveBeenCalledWith(stems[0]!.path)
  })
})

describe('StemsPanel: the mix you hear', () => {
  const stems = ['vocals', 'drums', 'bass'].map(stem)
  const panel = () =>
    wrap(<StemsPanel title="Song" subtitle="Full song" directory="D:\\out\\Song\\full-song" stems={stems} onClose={vi.fn()} />)

  it('offers no mix while every stem is audible', () => {
    panel()
    expect(screen.queryByTestId('drag-mix')).not.toBeInTheDocument()
  })

  it('writes what mute leaves audible as one file and drags it', async () => {
    panel()
    await userEvent.click(screen.getByRole('button', { name: 'Mute vocals' }))
    const handle = screen.getByTestId('drag-mix')
    expect(handle).toHaveTextContent('Preparing')
    expect(handle).toHaveAttribute('aria-disabled', 'true')
    await waitFor(() => expect(createMix.mutateAsync).toHaveBeenCalledWith([stems[1]!.path, stems[2]!.path]))
    await waitFor(() => expect(screen.getByTestId('drag-mix')).toHaveTextContent('Drag mix'))
    expect(screen.getByTestId('drag-mix')).toHaveAccessibleName('Drag the mix: No vocals')
    fireEvent.dragStart(screen.getByTestId('drag-mix'))
    expect(window.openstems.startDrag).toHaveBeenCalledWith([MIX_PATH])
  })

  it('drags the stem itself when solo leaves one', async () => {
    panel()
    await userEvent.click(screen.getByRole('button', { name: 'Solo bass' }))
    fireEvent.dragStart(screen.getByTestId('drag-mix'))
    expect(window.openstems.startDrag).toHaveBeenCalledWith([stems[2]!.path])
    expect(createMix.mutateAsync).not.toHaveBeenCalled()
  })
})

describe('StemsPanel: a set with groups', () => {
  const stems = [
    { ...stem('lead vocals'), group: 'vocals' },
    { ...stem('backing vocals'), group: 'vocals' },
    { ...stem('kick'), group: 'drums' },
    { ...stem('snare'), group: 'drums' },
    { ...stem('other drums'), group: 'drums' },
    stem('bass'),
  ]
  const panel = () =>
    wrap(<StemsPanel title="Song" subtitle="Every stem" directory="D:\\out\\Song\\every-stem" stems={stems} onClose={vi.fn()} />)

  it('puts a heading over the parts of each group and none over a stem on its own', () => {
    panel()
    expect(screen.getAllByTestId('stem-row')).toHaveLength(6)
    const headings = screen.getAllByTestId('stem-group')
    expect(headings.map((h) => h.getAttribute('data-group'))).toEqual(['vocals', 'drums'])
    expect(headings[1]).toHaveTextContent('Drums')
    expect(headings[1]).toHaveTextContent('3 parts')
    // Under its heading a part goes by its short name; its full name stays for a screen reader.
    const row = screen.getByRole('button', { name: 'Drag other drums' })
    expect(row).toHaveTextContent(/^other$/)
  })

  it('solos and mutes every part of a group from its heading', async () => {
    panel()
    await userEvent.click(screen.getByRole('button', { name: 'Solo drums' }))
    for (const name of ['kick', 'snare', 'other drums']) {
      expect(screen.getByRole('button', { name: `Solo ${name}` })).toHaveAttribute('aria-pressed', 'true')
    }
    expect(screen.getByRole('button', { name: 'Solo bass' })).toHaveAttribute('aria-pressed', 'false')
    // What is heard is the whole kit, and the mix says so.
    expect(screen.getByTestId('drag-mix')).toHaveAccessibleName('Drag the mix: Drums')
    await userEvent.click(screen.getByRole('button', { name: 'Solo drums' }))
    expect(screen.getByRole('button', { name: 'Solo kick' })).toHaveAttribute('aria-pressed', 'false')

    await userEvent.click(screen.getByRole('button', { name: 'Mute vocals' }))
    expect(screen.getByRole('button', { name: 'Mute lead vocals' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('button', { name: 'Mute vocals' })).toHaveAttribute('aria-pressed', 'true')
  })

  it('writes a group as one file when the pointer comes near, then drags it', async () => {
    panel()
    const handle = screen.getByRole('button', { name: 'Drag the drums as one file' })
    // Nothing is written for a group nobody reached for, and a drag before the file exists does nothing.
    expect(createMix.mutateAsync).not.toHaveBeenCalled()
    fireEvent.dragStart(handle)
    expect(window.openstems.startDrag).not.toHaveBeenCalled()
    fireEvent.pointerEnter(handle)
    await waitFor(() => expect(createMix.mutateAsync).toHaveBeenCalledWith([stems[2]!.path, stems[3]!.path, stems[4]!.path]))
    await waitFor(() => expect(handle).toHaveAttribute('data-path', MIX_PATH))
    fireEvent.dragStart(handle)
    expect(window.openstems.startDrag).toHaveBeenCalledWith([MIX_PATH])
  })
})

describe('Segmented', () => {
  const options = [
    { value: 'fast', label: 'Fast' },
    { value: 'balanced', label: 'Balanced' },
    { value: 'best', label: 'Best' },
  ]

  it('animates the thumb for a pointer change but not for the keyboard', async () => {
    const onChange = vi.fn()
    render(<Segmented label="Quality" value="balanced" options={options} onChange={onChange} />)
    const group = screen.getByRole('radiogroup', { name: 'Quality' })
    expect(group).toHaveAttribute('data-animate', 'false')

    await userEvent.click(screen.getByRole('radio', { name: 'Best' }))
    expect(onChange).toHaveBeenLastCalledWith('best')
    expect(group).toHaveAttribute('data-animate', 'true')

    // Keyboard-initiated changes are never animated.
    fireEvent.keyDown(screen.getByRole('radio', { name: 'Balanced' }), { key: 'ArrowLeft' })
    expect(onChange).toHaveBeenLastCalledWith('fast')
    expect(group).toHaveAttribute('data-animate', 'false')
  })
})

describe('CommitInput', () => {
  it('commits on Enter or blur, not on every key, and Escape reverts', async () => {
    const onCommit = vi.fn()
    render(<CommitInput aria-label="Template" value="{track} - {stem}" onCommit={onCommit} />)
    const input = screen.getByRole('textbox', { name: 'Template' })
    await userEvent.clear(input)
    await userEvent.type(input, '{{stem}')
    expect(onCommit).not.toHaveBeenCalled()
    await userEvent.keyboard('{Enter}')
    expect(onCommit).toHaveBeenCalledExactlyOnceWith('{stem}')

    await userEvent.type(input, ' extra')
    await userEvent.keyboard('{Escape}')
    expect(input).toHaveValue('{track} - {stem}')
    expect(onCommit).toHaveBeenCalledTimes(1)
  })
})

describe('ProgressBar', () => {
  it('snaps instead of sliding backwards when the value drops', () => {
    const { rerender } = render(<ProgressBar value={0.2} />)
    const fill = () => screen.getByRole('progressbar').firstElementChild as HTMLElement
    expect(fill()).toHaveAttribute('data-reset', 'false')
    rerender(<ProgressBar value={0.8} />)
    expect(fill()).toHaveAttribute('data-reset', 'false')
    rerender(<ProgressBar value={0} />) // a retried job
    expect(fill()).toHaveAttribute('data-reset', 'true')
    rerender(<ProgressBar value={0.1} />)
    expect(fill()).toHaveAttribute('data-reset', 'false')
  })
})

describe('toasts', () => {
  function Trigger() {
    const toast = useToast()
    return <button onClick={() => toast.show('Saved')}>show</button>
  }

  it('pause while hovered and leave after the time that was left', () => {
    vi.useFakeTimers()
    try {
      render(
        <ToastProvider>
          <Trigger />
        </ToastProvider>,
      )
      fireEvent.click(screen.getByRole('button', { name: 'show' }))
      const toast = screen.getByRole('status')

      act(() => vi.advanceTimersByTime(4000))
      fireEvent.pointerEnter(toast)
      expect(toast).toHaveAttribute('data-paused', 'true')
      act(() => vi.advanceTimersByTime(60_000)) // far past the five seconds: still there
      expect(screen.getByRole('status')).toBeInTheDocument()

      fireEvent.pointerLeave(toast)
      act(() => vi.advanceTimersByTime(900)) // one second was left
      expect(screen.getByRole('status')).not.toHaveAttribute('data-leaving')
      act(() => vi.advanceTimersByTime(200))
      expect(screen.getByRole('status')).toHaveAttribute('data-leaving', 'true')
      act(() => vi.advanceTimersByTime(200))
      expect(screen.queryByRole('status')).not.toBeInTheDocument()
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('renaming a song', () => {
  beforeEach(() => localStorage.setItem(SORT_KEY, 'run'))
  const queue = (selected: string | null = null) =>
    wrap(<QueueView recipes={[]} models={[]} selectedJob={selected} onSelect={vi.fn()} onAddFiles={vi.fn()} onPasteLink={vi.fn()} />)
  const stems = ['vocals', 'drums'].map(stem)

  it('from the menu of a waiting row: the title becomes a field, and Enter saves the name for its run', async () => {
    jobs = [job({ id: 'w', track_name: 'y2mate - Song' })]
    queue()
    const row = screen.getByTestId('job-row')
    fireEvent.contextMenu(row)
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Rename' }))
    const field = await within(row).findByLabelText<HTMLInputElement>('Song name')
    await waitFor(() => expect(field).toHaveFocus())
    expect(field.value).toBe('y2mate - Song')
    expect(field).toHaveAttribute('title', expect.stringContaining('will go by this name'))
    await userEvent.keyboard('Night Drive{Enter}')
    expect(rename.job.mutateAsync).toHaveBeenCalledExactlyOnceWith({ id: 'w', name: 'Night Drive' })
    expect(within(row).queryByLabelText('Song name')).not.toBeInTheDocument()
    expect(row).toHaveTextContent('Night Drive')
  })

  it('by a double click on the title of a finished row whose stems are open, which says its files are renamed too', async () => {
    jobs = [job({ id: 'd', state: 'done', stems, output_dir: 'D:\\out\\Song\\full-song' })]
    // Not while its stems are closed: the first click opens them, and the row may move.
    queue()
    await userEvent.dblClick(within(screen.getByTestId('job-row')).getByTestId('drag-source'))
    expect(screen.queryByLabelText('Song name')).not.toBeInTheDocument()
    cleanup()
    queue('d')
    const row = screen.getByTestId('job-row')
    await userEvent.dblClick(within(row).getByTestId('drag-source'))
    const field = within(row).getByLabelText('Song name')
    expect(field).toHaveAttribute('title', expect.stringContaining('stem folder and its files are renamed'))
    await userEvent.keyboard('Dusk{Enter}')
    expect(rename.job.mutateAsync).toHaveBeenCalledExactlyOnceWith({ id: 'd', name: 'Dusk' })
  })

  it('one field at a time: opening another row closes the first, saving what was typed', async () => {
    jobs = [job({ id: 'a', track_name: 'First' }), job({ id: 'b', track_name: 'Second' })]
    queue()
    const [first, second] = screen.getAllByTestId('job-row')
    await userEvent.dblClick(within(first!).getByTestId('drag-source'))
    await userEvent.keyboard('One')
    await userEvent.dblClick(within(second!).getByTestId('drag-source'))
    expect(rename.job.mutateAsync).toHaveBeenCalledExactlyOnceWith({ id: 'a', name: 'One' })
    expect(screen.getAllByLabelText('Song name')).toHaveLength(1)
    expect(within(second!).getByLabelText('Song name')).toHaveFocus()
  })

  it('not while the song is being separated: no item, and a double click does nothing', async () => {
    jobs = [job({ id: 'r', state: 'running', progress: 0.4 })]
    queue()
    const row = screen.getByTestId('job-row')
    await userEvent.dblClick(within(row).getByTestId('drag-source'))
    expect(screen.queryByLabelText('Song name')).not.toBeInTheDocument()
    fireEvent.contextMenu(row)
    await screen.findByRole('menuitem', { name: 'Cancel' })
    expect(screen.queryByRole('menuitem', { name: 'Rename' })).not.toBeInTheDocument()
  })

  it('says why when the engine refuses, and shows the old name again', async () => {
    rename.job.mutateAsync.mockRejectedValueOnce(new Error('this song is being separated: rename it when it is done'))
    jobs = [job({ id: 'w' })]
    queue()
    const row = screen.getByTestId('job-row')
    await userEvent.dblClick(within(row).getByTestId('drag-source'))
    await userEvent.keyboard('Dusk{Enter}')
    expect(await screen.findByText('this song is being separated: rename it when it is done')).toBeInTheDocument()
    expect(within(row).getByTestId('drag-source')).toHaveTextContent('Song')
  })

  describe('in the stems panel', () => {
    const panel = (onRename: ((name: string | null) => Promise<unknown>) | undefined = vi.fn(async () => undefined)) => {
      wrap(<StemsPanel title="Song" source="C:/in/Song.mp3" subtitle="Full song" directory="D:\\out\\Song\\full-song" stems={stems} onRename={onRename} onClose={vi.fn()} />)
      return onRename
    }

    it('the pencil beside the title opens the field, and goes while it is open', async () => {
      const onRename = panel()
      await userEvent.click(screen.getByRole('button', { name: 'Rename' }))
      const field = screen.getByLabelText('Song name')
      expect(field).toHaveFocus()
      expect(field.closest('h2')).not.toBeNull()
      expect(screen.queryByRole('button', { name: 'Rename' })).not.toBeInTheDocument()
      await userEvent.keyboard('Night Drive{Enter}')
      expect(onRename).toHaveBeenCalledExactlyOnceWith('Night Drive')
      expect(screen.getByRole('button', { name: 'Rename' })).toBeInTheDocument()
    })

    it('F2 opens it as it does for a file, and Space typed into the name does not play', async () => {
      const onRename = panel()
      await userEvent.keyboard('{F2}')
      expect(screen.getByLabelText('Song name')).toHaveFocus()
      await userEvent.keyboard('Night Drive{Enter}')
      expect(onRename).toHaveBeenCalledExactlyOnceWith('Night Drive')
      expect(screen.getByRole('button', { name: 'Play' })).toBeInTheDocument()
    })

    it('has no pencil and no F2 where the song cannot be renamed', async () => {
      wrap(<StemsPanel title="Song" subtitle="Full song" directory="D:\\out" stems={stems} onClose={vi.fn()} />)
      expect(screen.queryByRole('button', { name: 'Rename' })).not.toBeInTheDocument()
      await userEvent.keyboard('{F2}')
      expect(screen.queryByLabelText('Song name')).not.toBeInTheDocument()
    })
  })
})

describe('empty stems, as plain functions', () => {
  const of = (...empty: boolean[]) => empty.map((value, index) => ({ name: `s${index}`, empty: value }))

  it('leaves the empty ones out while hiding is on, in the stems own order', () => {
    const stems = of(false, true, false, true)
    expect(splitEmpty(stems, true)).toEqual({ shown: [stems[0], stems[2]], hidden: [stems[1], stems[3]] })
    // Off, and with nothing empty, the list is the very same one: nothing re-renders for it.
    expect(splitEmpty(stems, false).shown).toBe(stems)
    expect(splitEmpty(of(false, false), true).shown).toHaveLength(2)
    expect(splitEmpty<{ name: string; empty?: boolean }>([{ name: 'old' }], true)).toEqual({ shown: [{ name: 'old' }], hidden: [] })
  })

  it('shows every stem of a song that has nothing in any', () => {
    const silent = of(true, true)
    expect(splitEmpty(silent, true)).toEqual({ shown: silent, hidden: [] })
    expect(splitEmpty([], true)).toEqual({ shown: [], hidden: [] })
  })

  it('counts stems and says what a drag carries', () => {
    expect([0, 1, 2, 13].map(stemCount)).toEqual(['0 stems', '1 stem', '2 stems', '13 stems'])
    expect(dragAllHint(6, 0)).toBe('Drag every stem into your DAW or a folder')
    expect(dragAllHint(1, 5)).toBe('Drag the one stem with sound into your DAW or a folder. 5 empty ones stay behind')
    expect(dragAllHint(5, 1)).toBe('Drag the 5 stems with sound into your DAW or a folder. 1 empty one stays behind')
  })
})

describe('StemsPanel: empty stems', () => {
  // A rap song through the six-stem recipe: only the vocals and the drums hold anything.
  const stems = ['vocals', 'drums', 'bass', 'guitar', 'piano', 'other'].map((name) => ({
    ...stem(name),
    empty: !['vocals', 'drums'].includes(name),
  }))
  const onTrim = vi.fn()
  const panel = (hideEmpty: boolean) =>
    wrap(<StemsPanel title="Song" subtitle="Full song" directory="D:\out\Song\full-song" stems={stems} hideEmpty={hideEmpty} onTrim={onTrim} onClose={vi.fn()} />)
  const names = () => screen.getAllByTestId('waveform').map((el) => el.textContent)

  it('lists only the stems with sound, and names the rest in one line', () => {
    panel(true)
    expect(names()).toEqual(['vocals', 'drums'])
    const line = screen.getByTestId('empty-stems')
    expect(line).toHaveTextContent('4 empty: bass, guitar, piano, other')
    expect(within(line).getByRole('button', { name: 'Show empty stems' })).toHaveAttribute('aria-expanded', 'false')
  })

  it('drags, mixes and trims what is shown', async () => {
    panel(true)
    fireEvent.dragStart(screen.getByRole('button', { name: 'Drag all stems' }))
    expect(bridge.startDrag).toHaveBeenLastCalledWith([stems[0]!.path, stems[1]!.path])
    // Trim opens on the two with sound, not on six.
    await userEvent.click(screen.getByTestId('panel-trim'))
    expect(onTrim).toHaveBeenLastCalledWith(['vocals', 'drums'], expect.anything())
    // Of two stems, one muted leaves the other: its own file, and no mix to write.
    await userEvent.click(screen.getByRole('button', { name: 'Mute vocals' }))
    fireEvent.dragStart(screen.getByTestId('drag-mix'))
    expect(bridge.startDrag).toHaveBeenLastCalledWith([stems[1]!.path])
    expect(createMix.mutateAsync).not.toHaveBeenCalled()
  })

  it('brings the empty stems back where they belong, marked, and puts them away again', async () => {
    panel(true)
    await userEvent.click(screen.getByRole('button', { name: 'Show empty stems' }))
    expect(names()).toEqual(['vocals', 'drums', 'bass', 'guitar', 'piano', 'other'])
    const rows = screen.getAllByTestId('stem-row')
    expect(rows.map((row) => row.hasAttribute('data-empty'))).toEqual([false, false, true, true, true, true])
    expect(screen.getByTestId('empty-stems')).toHaveTextContent('4 empty shown: bass, guitar, piano, other')
    fireEvent.dragStart(screen.getByRole('button', { name: 'Drag all stems' }))
    expect(bridge.startDrag.mock.calls.at(-1)?.[0]).toHaveLength(6)
    await userEvent.click(screen.getByTestId('panel-trim'))
    expect(onTrim).toHaveBeenLastCalledWith(null, expect.anything())
    await userEvent.click(screen.getByRole('button', { name: 'Hide empty stems' }))
    expect(names()).toEqual(['vocals', 'drums'])
  })

  it('shows every stem with the setting off, and has no line about it', () => {
    panel(false)
    expect(names()).toHaveLength(6)
    expect(screen.queryByTestId('empty-stems')).not.toBeInTheDocument()
    // Still told apart: an empty stem's name steps back.
    expect(screen.getAllByTestId('stem-row')[3]).toHaveAttribute('data-empty')
  })

  it('has nothing to hide in a song whose stems all hold something', () => {
    wrap(<StemsPanel title="Song" subtitle="Full song" directory="D:\out" stems={['vocals', 'drums'].map(stem)} hideEmpty onClose={vi.fn()} />)
    expect(names()).toEqual(['vocals', 'drums'])
    expect(screen.queryByTestId('empty-stems')).not.toBeInTheDocument()
  })
})

describe('QueueView: empty stems', () => {
  beforeEach(() => localStorage.setItem(SORT_KEY, 'run'))
  afterEach(() => {
    delete engineSettings.hide_empty_stems
  })
  const stems = ['vocals', 'drums', 'bass'].map((name) => ({ ...stem(name), empty: name !== 'vocals' }))
  const view = () =>
    wrap(<QueueView recipes={[]} models={[]} selectedJob={null} onSelect={vi.fn()} onAddFiles={vi.fn()} onPasteLink={vi.fn()} />)

  it('counts and drags the stems with sound while hiding is on', () => {
    jobs = [job({ state: 'done', progress: 1, stems })]
    engineSettings.hide_empty_stems = true
    view()
    const handle = screen.getByRole('button', { name: 'Drag all stems of Song' })
    expect(handle).toHaveTextContent('1 stem')
    expect(handle).not.toHaveTextContent('stems')
    fireEvent.dragStart(handle)
    expect(bridge.startDrag).toHaveBeenLastCalledWith([stems[0]!.path])
  })

  it('counts and drags them all with it off', () => {
    jobs = [job({ state: 'done', progress: 1, stems })]
    view()
    const handle = screen.getByRole('button', { name: 'Drag all stems of Song' })
    expect(handle).toHaveTextContent('3 stems')
    fireEvent.dragStart(handle)
    expect(bridge.startDrag.mock.calls.at(-1)?.[0]).toHaveLength(3)
  })
})

describe('a stem hidden by hand, as plain functions', () => {
  it('is left out whatever the setting, and an empty one kept by hand stays in', () => {
    expect(isLeftOut({ hidden: true }, false)).toBe(true)
    expect(isLeftOut({ hidden: true, empty: false }, true)).toBe(true)
    expect(isLeftOut({ hidden: false, empty: true }, true)).toBe(false)
    // No choice: the setting decides, for empty stems only.
    expect(isLeftOut({ hidden: null, empty: true }, true)).toBe(true)
    expect(isLeftOut({ empty: true }, false)).toBe(false)
    expect(isLeftOut({ empty: false }, true)).toBe(false)

    const stems = [{ name: 'vocals' }, { name: 'hh', hidden: true }, { name: 'bass', empty: true }, { name: 'crash', empty: true, hidden: false }]
    expect(splitEmpty(stems, true)).toEqual({ shown: [stems[0], stems[3]], hidden: [stems[1], stems[2]] })
    expect(splitEmpty(stems, false)).toEqual({ shown: [stems[0], stems[2], stems[3]], hidden: [stems[1]] })
    // A song with every stem hidden shows them all: a list of nothing says less.
    const all = [{ name: 'a', hidden: true }, { name: 'b', hidden: true }]
    expect(splitEmpty(all, true).shown).toBe(all)
  })

  it('stores only a choice that differs from what the setting would do', () => {
    // A stem with sound: hidden by hand, and back to no choice at all.
    expect(hideChoice({ empty: false }, true)).toBe(true)
    expect(hideChoice({ empty: false, hidden: true }, true)).toBeNull()
    // An empty stem the setting leaves out: kept by hand, and back to the setting.
    expect(hideChoice({ empty: true }, true)).toBe(false)
    expect(hideChoice({ empty: true, hidden: false }, true)).toBeNull()
    // With the setting off an empty stem is like any other.
    expect(hideChoice({ empty: true }, false)).toBe(true)
    expect(hideChoice({ empty: true, hidden: true }, false)).toBeNull()
  })

  it('calls the stems left out "hidden" once one of them was hidden by hand', () => {
    expect(leftOutWord([{ empty: true }, { empty: true }])).toBe('empty')
    expect(leftOutWord([{ empty: true }, { hidden: true }])).toBe('hidden')
    expect(dragAllHint(4, 2, 'hidden')).toBe('Drag the 4 stems shown into your DAW or a folder. 2 hidden ones stay behind')
    expect(dragAllHint(1, 1, 'hidden')).toBe('Drag the one stem shown into your DAW or a folder. 1 hidden one stays behind')
  })
})

describe('StemsPanel: naming a stem', () => {
  const DIR = 'D:\\out\\Song\\every-stem'
  const kit = [
    { ...stem('kick'), group: 'drums' },
    { ...stem('other drums'), group: 'drums' },
    stem('bass'),
  ]
  const panel = (stems: StemFile[] = kit) =>
    wrap(<StemsPanel title="Song" subtitle="Every stem" directory={DIR} stems={stems} onClose={vi.fn()} />)
  const nameOf = (stemName: string) =>
    within(screen.getByRole('button', { name: new RegExp(`^Drag ${stemName}$`) })).getByTestId('stem-name')

  it('opens a field on a double click, and Enter saves the name for the stem', async () => {
    panel()
    await userEvent.dblClick(nameOf('other drums'))
    const field = screen.getByRole('textbox', { name: 'Name of other drums' })
    expect(field).toHaveValue('other')
    expect(field).toHaveFocus()
    await userEvent.clear(field)
    await userEvent.type(field, 'Open Hat{Enter}')
    expect(setLabels.mutateAsync).toHaveBeenCalledExactlyOnceWith({ directory: DIR, stems: { 'other drums': 'Open Hat' } })
    // The name typed is shown at once, in the same place.
    expect(screen.queryByRole('textbox', { name: /^Name of/ })).not.toBeInTheDocument()
    expect(screen.getByText('Open Hat')).toBeInTheDocument()
  })

  it('opens it on F2 too, renaming the stem and not the song', async () => {
    const onRename = vi.fn(async () => undefined)
    wrap(<StemsPanel title="Song" subtitle="Every stem" directory={DIR} stems={kit} onRename={onRename} onClose={vi.fn()} />)
    screen.getByRole('button', { name: 'Drag kick' }).focus()
    await userEvent.keyboard('{F2}')
    expect(screen.getByRole('textbox', { name: 'Name of kick' })).toHaveFocus()
    expect(screen.queryByRole('textbox', { name: 'Song name' })).not.toBeInTheDocument()
    // Escape leaves it as it was.
    await userEvent.keyboard('Thump{Escape}')
    expect(setLabels.mutateAsync).not.toHaveBeenCalled()
    expect(nameOf('kick')).toHaveTextContent('kick')
  })

  it('shows a name the user gave, everywhere the stem is named, and keeps it keyed by its own', () => {
    panel([kit[0]!, { ...kit[1]!, label: 'Open Hat' }, kit[2]!])
    expect(nameOf('Open Hat')).toHaveTextContent(/^Open Hat$/)
    // Every button of the row says it by that name; the panel still asks for it by its own.
    expect(screen.getByRole('button', { name: 'Solo Open Hat' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Hide Open Hat' })).toBeInTheDocument()
  })

  it('emptied, or given its own name back, the stem goes by the recipe\'s name', async () => {
    panel([kit[0]!, { ...kit[1]!, label: 'Open Hat' }, kit[2]!])
    await userEvent.dblClick(nameOf('Open Hat'))
    const field = screen.getByRole('textbox', { name: 'Name of Open Hat' })
    expect(field).toHaveAttribute('placeholder', 'other')
    await userEvent.clear(field)
    await userEvent.keyboard('{Enter}')
    expect(setLabels.mutateAsync).toHaveBeenLastCalledWith({ directory: DIR, stems: { 'other drums': null } })
    // Until the list has the engine's answer, the row is the one it was, showing what was typed.
    await userEvent.dblClick(nameOf('Open Hat'))
    await userEvent.clear(screen.getByRole('textbox', { name: /^Name of/ }))
    await userEvent.type(screen.getByRole('textbox', { name: /^Name of/ }), 'other{Enter}')
    // The short name it already shows is no change: nothing more is sent.
    expect(setLabels.mutateAsync).toHaveBeenCalledTimes(1)
  })

  it('says why when the engine refuses, and shows the old name again', async () => {
    setLabels.mutateAsync.mockRejectedValueOnce(new Error('another stem of this song is already called "bass"'))
    panel()
    await userEvent.dblClick(nameOf('kick'))
    await userEvent.clear(screen.getByRole('textbox', { name: /^Name of/ }))
    await userEvent.type(screen.getByRole('textbox', { name: /^Name of/ }), 'Bass{Enter}')
    expect(await screen.findByText(/already called "bass"/)).toBeInTheDocument()
    expect(nameOf('kick')).toHaveTextContent(/^kick$/)
  })

  it('names a mix by what its stems go by', () => {
    panel([kit[0]!, { ...kit[1]!, label: 'Open Hat' }, kit[2]!])
    expect(mixName(['other drums'], [kit[0]!, { ...kit[1]!, label: 'Open Hat' }, kit[2]!])).toBe('Open Hat')
    expect(mixName(['kick', 'bass'], [kit[0]!, { ...kit[1]!, label: 'Open Hat' }, kit[2]!])).toBe('no Open Hat')
    expect(mixName(['kick', 'other drums'], [kit[0]!, { ...kit[1]!, label: 'Open Hat' }, kit[2]!])).toBe('drums')
  })
})

describe('StemsPanel: hiding a stem by hand', () => {
  const DIR = 'D:\\out\\Song\\full-song'
  const base = ['vocals', 'drums', 'bass', 'other'].map(stem)
  const panel = (stems: StemFile[], hideEmpty = true) =>
    wrap(<StemsPanel title="Song" subtitle="Full song" directory={DIR} stems={stems} hideEmpty={hideEmpty} onClose={vi.fn()} />)
  const names = () => screen.getAllByTestId('waveform').map((el) => el.textContent)

  it('every row has Hide, which keeps the choice with the song', async () => {
    panel(base)
    expect(screen.queryByTestId('empty-stems')).not.toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Hide drums' }))
    expect(setHidden.mutateAsync).toHaveBeenCalledExactlyOnceWith({ directory: DIR, stems: { drums: true } })
  })

  it('leaves a hidden stem out of the list, the drag and the trimmer, with the setting on or off', async () => {
    for (const hideEmpty of [true, false]) {
      const onTrim = vi.fn()
      wrap(
        <StemsPanel title="Song" subtitle="Full song" directory={DIR} stems={base.map((s) => (s.name === 'drums' ? { ...s, hidden: true } : s))} hideEmpty={hideEmpty} onTrim={onTrim} onClose={vi.fn()} />,
      )
      expect(names()).toEqual(['vocals', 'bass', 'other'])
      expect(screen.getByTestId('empty-stems')).toHaveTextContent('1 hidden: drums')
      fireEvent.dragStart(screen.getByRole('button', { name: 'Drag all stems' }))
      expect(bridge.startDrag.mock.calls.at(-1)?.[0]).toEqual([base[0]!.path, base[2]!.path, base[3]!.path])
      await userEvent.click(screen.getByTestId('panel-trim'))
      expect(onTrim).toHaveBeenLastCalledWith(['vocals', 'bass', 'other'], expect.anything())
      cleanup()
    }
  })

  it('shows it again in its place, marked, with the way back on its row', async () => {
    panel(base.map((s) => (s.name === 'drums' ? { ...s, hidden: true } : s)))
    await userEvent.click(screen.getByRole('button', { name: 'Show hidden stems' }))
    expect(names()).toEqual(['vocals', 'drums', 'bass', 'other'])
    expect(screen.getByTestId('empty-stems')).toHaveTextContent('1 hidden shown: drums')
    const rows = screen.getAllByTestId('stem-row')
    expect(rows.map((row) => row.hasAttribute('data-out'))).toEqual([false, true, false, false])
    // The stem that is out offers to come back; the others still offer Hide.
    await userEvent.click(within(rows[1]!).getByRole('button', { name: 'Show drums again' }))
    expect(setHidden.mutateAsync).toHaveBeenCalledExactlyOnceWith({ directory: DIR, stems: { drums: null } })
    expect(within(rows[0]!).getByRole('button', { name: 'Hide vocals' })).toBeInTheDocument()
  })

  it('an empty stem can be kept in the list, and both kinds are named together as hidden', async () => {
    const stems = base.map((s) => (s.name === 'bass' ? { ...s, empty: true } : s.name === 'drums' ? { ...s, hidden: true } : s))
    panel(stems)
    expect(names()).toEqual(['vocals', 'other'])
    expect(screen.getByTestId('empty-stems')).toHaveTextContent('2 hidden: drums, bass')
    await userEvent.click(screen.getByRole('button', { name: 'Show hidden stems' }))
    await userEvent.click(screen.getByRole('button', { name: 'Show bass again' }))
    expect(setHidden.mutateAsync).toHaveBeenCalledExactlyOnceWith({ directory: DIR, stems: { bass: false } })
    cleanup()
    // Kept by hand, it is listed with the setting on, and hiding it again leaves it to the setting.
    panel(base.map((s) => (s.name === 'bass' ? { ...s, empty: true, hidden: false } : s)))
    expect(names()).toEqual(['vocals', 'drums', 'bass', 'other'])
    await userEvent.click(screen.getByRole('button', { name: 'Hide bass' }))
    expect(setHidden.mutateAsync).toHaveBeenLastCalledWith({ directory: DIR, stems: { bass: null } })
  })

  it('says why when the choice cannot be kept', async () => {
    setHidden.mutateAsync.mockRejectedValueOnce(new Error('this song is being separated again: wait until it is done'))
    panel(base)
    await userEvent.click(screen.getByRole('button', { name: 'Hide drums' }))
    expect(await screen.findByText('this song is being separated again: wait until it is done')).toBeInTheDocument()
    expect(names()).toEqual(['vocals', 'drums', 'bass', 'other'])
  })
})
