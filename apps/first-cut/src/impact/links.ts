// Site-relative paths that open a Jira object. Every path starts with "/"; the page prefixes the site's base URL.
import { numericFieldId } from '../model/types';

export type LinkTarget =
  | { kind: 'field'; fieldId: string }
  | { kind: 'context'; fieldId: string }
  | { kind: 'screen'; screenId: string }
  | { kind: 'fieldConfig'; configId: string }
  | { kind: 'workflow'; workflowName: string; transitionId?: string }
  | { kind: 'filter'; filterId: string }
  | { kind: 'board'; boardId: string }
  | { kind: 'requestType'; projectKey: string; requestTypeId: string }
  | { kind: 'automationRule'; ruleId: string; projectKeys: readonly string[]; projectTypeKey?: string | null }
  | { kind: 'project'; projectKey: string }
  /** an issue search on the site */
  | { kind: 'issues'; jql: string };

/** The admin page that opens the object, or null when the id gives no usable path (a non-numeric field id). */
export function linkFor(target: LinkTarget): string | null {
  switch (target.kind) {
    case 'field':
    case 'context': {
      const n = numericFieldId(target.fieldId);
      return n === null ? null : `/secure/admin/ConfigureCustomField!default.jspa?customFieldId=${n}`;
    }
    case 'screen':
      return `/secure/admin/ConfigureFieldScreen.jspa?id=${encodeURIComponent(target.screenId)}`;
    case 'fieldConfig':
      return `/secure/admin/ConfigureFieldLayout!default.jspa?id=${encodeURIComponent(target.configId)}`;
    case 'workflow': {
      // ViewWorkflow.jspa answers 404 ("dead link") on the test site; these two redirect by name to the new workflow editor,
      // the transition one with the transition selected (read-only GETs, 20 Dec 2026, also for 'jira' and 'Builds Workflow')
      const name = encodeURIComponent(target.workflowName);
      return target.transitionId === undefined
        ? `/secure/admin/workflows/ViewWorkflowSteps.jspa?workflowMode=live&workflowName=${name}`
        : `/secure/admin/workflows/ViewWorkflowTransition.jspa?workflowMode=live&workflowName=${name}&workflowTransition=${encodeURIComponent(target.transitionId)}`;
    }
    case 'filter':
      return `/issues/?filter=${encodeURIComponent(target.filterId)}`;
    case 'board':
      return `/secure/RapidBoard.jspa?rapidView=${encodeURIComponent(target.boardId)}`;
    case 'requestType':
      return `/jira/servicedesk/projects/${encodeURIComponent(target.projectKey)}/settings/request-types/request-type/${encodeURIComponent(target.requestTypeId)}`;
    case 'automationRule': {
      // a rule scoped to one project lives under that project's settings; the path differs by project type
      const only = target.projectKeys.length === 1 ? target.projectKeys[0] : undefined;
      const rule = `settings/automate#/rule/${encodeURIComponent(target.ruleId)}`;
      if (only === undefined) return `/jira/settings/automation#/rule/${encodeURIComponent(target.ruleId)}`;
      const product = target.projectTypeKey === 'service_desk' ? 'servicedesk' : target.projectTypeKey === 'business' ? 'core' : 'software';
      return `/jira/${product}/projects/${encodeURIComponent(only)}/${rule}`;
    }
    case 'project':
      return `/browse/${encodeURIComponent(target.projectKey)}`;
    case 'issues':
      return `/issues/?jql=${encodeURIComponent(target.jql)}`;
  }
}
