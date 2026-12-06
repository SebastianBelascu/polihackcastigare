// Vizualizatorul de documente: o listă (ex. tot dosarul) și documentul deschis din ea.

import { create } from 'zustand';

export interface ViewDoc {
  key: string;
  name: string;
  /** tipul așteptat; cel real se vede din octeți */
  mime?: string;
  /** rândul mic de sub nume: secțiunea, data, „intern” */
  meta?: string;
  load: () => Promise<Blob>;
}

interface ViewerState {
  docs: ViewDoc[];
  index: number;
}

export const useViewer = create<ViewerState>(() => ({ docs: [], index: 0 }));

export const openViewer = (docs: ViewDoc | ViewDoc[], index = 0) => useViewer.setState({ docs: Array.isArray(docs) ? docs : [docs], index });
export const closeViewer = () => useViewer.setState({ docs: [], index: 0 });
export const stepViewer = (by: number) => useViewer.setState((s) => ({ index: (s.index + by + s.docs.length) % s.docs.length }));
