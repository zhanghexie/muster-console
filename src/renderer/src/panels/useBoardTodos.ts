import { useState } from 'react';
import type { BoardTodo } from '../../../shared/boardTodo';
import { useAsyncQuery } from '../hooks/useAsyncQuery';
import { useIpcEvent } from '../hooks/useIpcEvent';

export function useBoardTodos(): { todos: BoardTodo[]; error: string; loaded: boolean } {
  const [revision, setRevision] = useState(0);
  useIpcEvent('boardTodos:changed', () => setRevision(value => value + 1));
  const result = useAsyncQuery([revision], () => window.api.boardTodos.list());
  return { todos: result.data ?? [], error: result.error instanceof Error ? result.error.message : result.error == null ? '' : String(result.error), loaded: result.data !== undefined };
}
