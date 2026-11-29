import type { UpdateState } from '@shared/api'
import { useEffect, useState } from 'react'

export function useUpdateState(): UpdateState {
  const [state, setState] = useState<UpdateState>({ kind: 'idle' })
  useEffect(() => {
    let live = true
    let pushed = false
    const stop = window.interleaf.onUpdateState((next) => {
      pushed = true
      setState(next)
    })
    // The state can change before this mounts, so ask as well as listen.
    void window.interleaf.getUpdateState().then((current) => {
      if (live && !pushed) setState(current)
    })
    return () => {
      live = false
      stop()
    }
  }, [])
  return state
}

export function updateSummary(state: UpdateState): string {
  switch (state.kind) {
    case 'unsupported':
      return 'Only in the installed app'
    case 'idle':
      return 'Not checked yet'
    case 'checking':
      return 'Checking…'
    case 'current':
      return 'Up to date'
    case 'downloading':
      return `Downloading ${state.version}, ${state.percent}%`
    case 'ready':
      return `${state.version} is ready`
    case 'failed':
      return state.message
  }
}
