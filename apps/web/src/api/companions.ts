import { apiRequest, apiRequestVoid } from './client.js';

export type CompanionReportReason =
  'spam' | 'harassment' | 'inappropriate' | 'fake_profile' | 'other';

export const COMPANION_REPORT_REASON_LABELS: Readonly<Record<CompanionReportReason, string>> = {
  spam: 'Spam / quảng cáo',
  harassment: 'Quấy rối',
  inappropriate: 'Nội dung không phù hợp',
  fake_profile: 'Hồ sơ giả mạo',
  other: 'Lý do khác',
};

export interface CompanionSettings {
  optIn: boolean;
}

export interface CompanionMatch {
  userId: string;
  displayName: string;
  interests: string[];
  matchScore: number;
  matchReason: string;
  matchSource: 'ai' | 'fallback';
}

export interface BlockedCompanion {
  userId: string;
  displayName: string;
  createdAt: string;
}

export interface CompanionReport {
  id: string;
  reporterId: string;
  reportedId: string;
  reason: CompanionReportReason;
  note: string | null;
  createdAt: string;
}

export function getCompanionSettings(signal?: AbortSignal): Promise<CompanionSettings> {
  return apiRequest<CompanionSettings>(
    '/v1/companions/settings',
    signal === undefined ? {} : { signal },
  );
}

export function updateCompanionSettings(optIn: boolean): Promise<CompanionSettings> {
  return apiRequest<CompanionSettings>('/v1/companions/settings', {
    method: 'PUT',
    body: { optIn },
  });
}

export async function listCompanions(signal?: AbortSignal): Promise<CompanionMatch[]> {
  const page = await apiRequest<{ items: CompanionMatch[] }>(
    '/v1/companions',
    signal === undefined ? {} : { signal },
  );
  return page.items;
}

export async function listBlockedCompanions(signal?: AbortSignal): Promise<BlockedCompanion[]> {
  const page = await apiRequest<{ items: BlockedCompanion[] }>(
    '/v1/companions/blocks',
    signal === undefined ? {} : { signal },
  );
  return page.items;
}

export function blockCompanion(userId: string): Promise<void> {
  return apiRequestVoid(`/v1/companions/${encodeURIComponent(userId)}/block`, {
    method: 'POST',
  });
}

export function unblockCompanion(userId: string): Promise<void> {
  return apiRequestVoid(`/v1/companions/${encodeURIComponent(userId)}/block`, {
    method: 'DELETE',
  });
}

export function reportCompanion(
  userId: string,
  input: { reason: CompanionReportReason; note?: string },
): Promise<CompanionReport> {
  const note = input.note?.trim() ?? '';
  return apiRequest<CompanionReport>(`/v1/companions/${encodeURIComponent(userId)}/report`, {
    method: 'POST',
    body: {
      reason: input.reason,
      ...(note === '' ? {} : { note }),
    },
  });
}

/** Admin only: the reports of all users, newest first. The API takes a limit from 1 to 200. */
export async function listCompanionReports(
  limit: number,
  signal?: AbortSignal,
): Promise<CompanionReport[]> {
  const page = await apiRequest<{ items: CompanionReport[] }>(
    `/v1/ops/companion-reports?limit=${String(limit)}`,
    signal === undefined ? {} : { signal },
  );
  return page.items;
}
