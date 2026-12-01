import * as vscode from 'vscode';
import { defaultZoneRules, ZoneRules } from './gh/types';

export function readConfig(): vscode.WorkspaceConfiguration {
  return vscode.workspace.getConfiguration('gheActions');
}

export function ghPathSetting(): string {
  return readConfig().get<string>('ghPath')?.trim() ?? '';
}

export function pollIntervalMs(): number {
  const value = readConfig().get<number>('pollIntervalMs') ?? 8000;
  return Number.isFinite(value) && value >= 3000 ? value : 8000;
}

export function remoteName(): string {
  return readConfig().get<string>('remote')?.trim() || 'origin';
}

export function repositoryOverride(): string {
  return readConfig().get<string>('repository')?.trim() ?? '';
}

export function zoneRules(): ZoneRules {
  const cfg = readConfig();
  return {
    cnFilePrefix: cfg.get<string>('zones.cnFilePrefix') || defaultZoneRules.cnFilePrefix,
    cnNameToken: cfg.get<string>('zones.cnNameToken') || defaultZoneRules.cnNameToken,
    dangerKeyword: cfg.get<string>('zones.dangerKeyword') || defaultZoneRules.dangerKeyword,
  };
}
