export interface ChatMediaImportIntent {
  needsFileSelection: boolean;
  addToTimeline: boolean;
}

const MEDIA_WORDS = /\b(video|footage|clip|media|file|gif|meme|reaction|image)s?\b/i;
const MEDIA_ACTIONS =
  /\b(import|add|upload|include|use|place|put|insert|overlay|edit|create|make|cut|highlight|shorten)\b/i;

/** Decide whether a chat request needs a local media picker and where to import it. */
export function chatMediaImportIntent(text: string): ChatMediaImportIntent {
  const needsFileSelection = MEDIA_WORDS.test(text) && MEDIA_ACTIONS.test(text);
  const assetsOnly =
    /\b(?:only|just)\s+(?:import|upload|add)\b/i.test(text) ||
    /\b(?:to|into)\s+(?:the\s+)?(?:project\s+)?assets?\b/i.test(text) ||
    /\bassets?\s+only\b/i.test(text);
  const asksForPlacement =
    /\b(timeline|sequence|composition|overlay|reaction|at\s+\d{1,2}:?\d{0,2})\b/i.test(text) ||
    (/\b(add|include|use|place|put|insert|edit|create|make|cut|highlight|shorten)\b/i.test(text) &&
      /\b(gif|meme|reaction|video|footage|clip|image)\b/i.test(text));

  return {
    needsFileSelection,
    addToTimeline: needsFileSelection && !assetsOnly && asksForPlacement,
  };
}
