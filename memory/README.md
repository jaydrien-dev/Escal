Shared memory (spec 11A). `memory.ts` is the whole module: upload, add, approve, supersede, conflict, correct, propagate, usage, archive and restore, and the tidy-up that proposes what to archive. Nothing is deleted.
Session 7 must call `recordUsage` for every agent output and `markOutputSent` when one goes out.
