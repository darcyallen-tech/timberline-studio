import { useState } from 'react';
import SysMeter from './SysMeter';

type Props = {
  projectPath: string | null;
  message: string;
  tone?: 'ok' | 'busy' | 'err' | 'idle';
  /** Shown when nothing newer was reported (tab / state context). */
  context?: string;
  unsaved?: boolean;
  /** Right-hand text when no project is open (e.g. "3 projects"). */
  emptyLabel?: string;
};

export default function StatusBar({ projectPath, message, tone = 'idle', context, unsaved, emptyLabel = 'No project open' }: Props) {
  const [copied, setCopied] = useState(false);
  const versionText = `v${__APP_VERSION__} \u00B7 build ${__BUILD_TIME__}`;
  const copyBuildInfo = async () => {
    const info = `Timberline Studio v${__APP_VERSION__}\nBuild: ${__BUILD_TIME__} MT\nExe: ${__EXE_NAME__}`;
    try {
      await navigator.clipboard.writeText(info);
    } catch {
      const ta = document.createElement('textarea');
      ta.value = info;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
    }
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1500);
  };
  const cls =
    tone === 'ok'
      ? 'status-ok'
      : tone === 'busy'
        ? 'status-busy'
        : tone === 'err'
          ? 'status-err'
          : '';
  return (
    <div className="status-bar">
      <span className={message ? cls : ''} role="status" aria-live="polite" aria-atomic="true">
        {message || context || 'Ready'}
      </span>
      {unsaved && (
        <span className="chip status-unsaved" title="Live settings differ from every library rock">
          Unsaved
        </span>
      )}
      <span className="path" title={projectPath ?? undefined}>
        {projectPath ?? emptyLabel}
      </span>
      <SysMeter />
      <button
        type="button"
        className="build-version"
        onClick={copyBuildInfo}
        title={copied ? 'Copied' : 'Click to copy build info'}
        aria-label={`${versionText}. Click to copy build info`}
      >
        {versionText}
        {copied && <span className="build-version-tip" role="status">Copied</span>}
      </button>
    </div>
  );
}
