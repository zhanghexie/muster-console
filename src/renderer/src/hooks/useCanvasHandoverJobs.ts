import { useCallback, useEffect, useRef, useState } from 'react';
import type { FreePoint, FreePort } from '../panels/freeViewGeom';

type Job = { cancelled: boolean };
type Stub = { world: FreePoint; from: string; fromPort: FreePort };
/** Own in-flight handover preparations and their visible canvas placeholders. */
export function useCanvasHandoverJobs() {
  const jobs = useRef(new Map<string, Job>());
  const mounted = useRef(true);
  const [handoverJobs, setJobs] = useState<Record<string, string>>({});
  const [handoverStubs, setStubs] = useState<Record<string, Stub>>({});
  useEffect(() => { mounted.current = true; return () => {
    mounted.current = false;
    for (const job of jobs.current.values()) job.cancelled = true;
  }; }, []);
  const begin = useCallback((id: string, stub: Stub): Job | null => {
    if ([...jobs.current.values()].some(job => !job.cancelled)) return null;
    const job = { cancelled: false }; jobs.current.set(id, job);
    setStubs(previous => ({ ...previous, [id]: stub }));
    setJobs(previous => ({ ...previous, [stub.from]: id }));
    return job;
  }, []);
  const cancel = useCallback((id: string) => {
    const job = jobs.current.get(id); if (job) job.cancelled = true;
    setJobs(previous => Object.fromEntries(Object.entries(previous).filter(([, value]) => value !== id)));
    setStubs(previous => { const next = { ...previous }; delete next[id]; return next; });
  }, []);
  const finish = useCallback((id: string, from: string) => {
    jobs.current.delete(id);
    if (!mounted.current) return;
    setJobs(previous => { const next = { ...previous }; if (next[from] === id) delete next[from]; return next; });
    setStubs(previous => { const next = { ...previous }; delete next[id]; return next; });
  }, []);
  const isLive = useCallback((job: Job) => mounted.current && !job.cancelled, []);
  return { handoverJobs, handoverStubs, begin, cancel, finish, isLive };
}
