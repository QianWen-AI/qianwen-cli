import type { TokenPlanAddonsViewModel } from '../../view-models/subscription/tokenplan-addons.js';
import { tokenPlanAddonSpec } from '../../ui/TokenPlanAddons.js';
import { commercialOutputLines, commercialWidth } from '../../ui/commercialOutput.js';

export function tokenPlanAddonsLines(vm: TokenPlanAddonsViewModel, width = 120): string[] {
  return commercialOutputLines(tokenPlanAddonSpec(vm), width);
}

export function renderTextTokenPlanAddons(vm: TokenPlanAddonsViewModel): void {
  console.log(tokenPlanAddonsLines(vm, commercialWidth()).join('\n'));
}
