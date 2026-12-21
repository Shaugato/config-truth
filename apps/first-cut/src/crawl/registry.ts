// The stages in run order (the order of STAGES in model/types.ts; each stage's `needs` are earlier in the list).
import { boardsStage } from './boards';
import { contextsStage } from './contexts';
import { fieldConfigsStage } from './field-configs';
import { fieldSchemesStage } from './field-schemes';
import { fieldsStage } from './fields';
import { filtersStage } from './filters';
import { projectsStage } from './projects';
import { requestTypesStage } from './request-types';
import { screensStage } from './screens';
import type { StageRunner } from './stage';
import { workflowsStage } from './workflows';

export const STAGE_RUNNERS: readonly StageRunner[] = [
  projectsStage,
  fieldsStage,
  contextsStage,
  screensStage,
  fieldSchemesStage,
  fieldConfigsStage,
  workflowsStage,
  filtersStage,
  boardsStage,
  requestTypesStage,
];
