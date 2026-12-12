export * from './types.js';
export * from './registry.js';
export * from './text.js';
export * from './ccfolia.js';
export * from './rplgen.js';
export * from './rplgen-mediadef.js';
export * from './json.js';
export * from './folder.js';

import { ImporterRegistry } from './registry.js';
import { TextImporter } from './text.js';
import { StoryScriptCueImporter } from './cue-markers.js';
import { RenpyDialogueImporter } from './renpy-dialogue.js';
import { CocofoliaImporter } from './ccfolia.js';
import { RplGenImporter } from './rplgen.js';
import { GenericJsonImporter } from './json.js';

export function createDefaultImporterRegistry(): ImporterRegistry {
  return new ImporterRegistry()
    .register(RplGenImporter)
    .register(CocofoliaImporter)
    .register(GenericJsonImporter)
    .register(RenpyDialogueImporter)
    .register(StoryScriptCueImporter)
    .register(TextImporter);
}
export * from './story-script.js';
export * from './wheel-history.js';
export * from './cue-markers.js';
export * from './renpy-dialogue.js';
export * from './rpgmaker.js';
