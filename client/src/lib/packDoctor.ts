import {
  VoicePack,
  VoiceAction,
  VOICE_ACTIONS,
  CORE_ACTIONS,
  ACTION_RECOMMENDED_CLIPS,
} from '@/types/voicepack';

export interface PackDoctorIssue {
  severity: 'error' | 'warning';
  action?: VoiceAction;
  message: string;
}

export interface PackDoctorReport {
  status: 'ready' | 'warnings' | 'blocked';
  issues: PackDoctorIssue[];
}

/**
 * Inspect a VoicePack before building and return actionable errors and warnings.
 */
export function analyzeVoicePack(pack: VoicePack): PackDoctorReport {
  const issues: PackDoctorIssue[] = [];

  if (!pack.name.trim()) {
    issues.push({ severity: 'error', message: 'Pack name is required.' });
  } else if (pack.name.length > 50) {
    issues.push({ severity: 'error', message: 'Pack name must be 50 characters or fewer.' });
  }

  if (pack.description.length > 200) {
    issues.push({ severity: 'error', message: 'Description must be 200 characters or fewer.' });
  }

  for (const action of CORE_ACTIONS) {
    if (pack.clips[action].length === 0) {
      issues.push({
        severity: 'error',
        action,
        message: `Missing required ${action} clips (need at least 1).`,
      });
    }
  }

  for (const action of VOICE_ACTIONS) {
    const clips = pack.clips[action];
    const invalidCount = clips.filter((c) => !c.isValid).length;
    if (invalidCount > 0) {
      issues.push({
        severity: 'error',
        action,
        message: `${action}: ${invalidCount} clip${invalidCount === 1 ? '' : 's'} failed validation.`,
      });
    }

    const warningCount = clips.filter((c) => c.isValid && c.validationWarnings.length > 0).length;
    if (warningCount > 0) {
      issues.push({
        severity: 'warning',
        action,
        message: `${action}: ${warningCount} clip${warningCount === 1 ? '' : 's'} exceed recommended duration.`,
      });
    }

    const rec = ACTION_RECOMMENDED_CLIPS[action].recommended;
    if (clips.length > 0 && clips.length < rec) {
      issues.push({
        severity: 'warning',
        action,
        message: `${action}: ${clips.length}/${rec} recommended clips.`,
      });
    } else if (clips.length === 0 && !CORE_ACTIONS.includes(action)) {
      issues.push({
        severity: 'warning',
        action,
        message: `${action}: no clips (will fall back to Normal[0]).`,
      });
    }
  }

  if (pack.clips.Sing.length === 0 && pack.clips.Normal.length > 0 && pack.clips.Normal[0].duration > 1.0) {
    issues.push({
      severity: 'warning',
      action: 'Sing',
      message: `Sing fallback uses Normal #1 (${pack.clips.Normal[0].duration.toFixed(1)}s); shorter clips (<= 1.0s) sound better when repeated.`,
    });
  }

  const hasError = issues.some((i) => i.severity === 'error');
  const hasWarning = issues.some((i) => i.severity === 'warning');
  return {
    status: hasError ? 'blocked' : hasWarning ? 'warnings' : 'ready',
    issues,
  };
}
