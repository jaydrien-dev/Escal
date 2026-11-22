import { movesToLearnFrom, saveHelperLesson } from './objectives.ts';
import type { ToolSpec } from './llm.ts';
import type { Ctx, Tool } from './team.ts';

// Every helper may write a lesson from a move that has a result (Session 23). It cannot invent one: the move must exist and have a result that a person or a recorded event gave it.
const SPEC: ToolSpec = {
  name: 'write_lesson',
  description: "Learn from a move that has a result. Without move_id: list the moves that have a result and no lesson yet. With move_id and lesson: keep one short sentence about what KIND of thing was tried, in general words (say \"a client\", \"a supplier\"; no name, number, date, address or link). Whether it worked or failed is taken from the move's own result, not from you. The lesson goes along with the business's seed.",
  parameters: { type: 'object', properties: { move_id: { type: 'string' }, lesson: { type: 'string' } } },
};
export const OBJECTIVE_TOOLS: Tool[] = [{
  spec: SPEC,
  run: async (args, c: Ctx) => {
    const id = typeof args.move_id === 'string' ? args.move_id.trim() : '';
    if (!id) {
      const ms = await movesToLearnFrom(c.a.dal);
      return ms.length ? ms.map((m) => `move_id ${m.id} [${m.result}${m.said ? `: ${m.said.slice(0, 100)}` : ''}] ${m.what.slice(0, 150)}`).join('\n') : 'No move with a result is waiting for a lesson.';
    }
    return saveHelperLesson(c.a, c.task.agent, id, typeof args.lesson === 'string' ? args.lesson : '');
  },
}];
