import { apiRequest } from './client.js';

/** docs/contract/reports.md, section 2. */
export type ReportReason = 'closed' | 'wrong_price' | 'too_far' | 'not_a_fit';

export const REPORT_REASON_LABELS: Readonly<Record<ReportReason, string>> = {
  closed: 'Đóng cửa',
  wrong_price: 'Sai giá',
  too_far: 'Quá xa',
  not_a_fit: 'Không phù hợp',
};

export interface StopReport {
  id: string;
  planId: string;
  tripId: string;
  groupId: string;
  reporterId: string;
  dayIndex: number;
  stopIndex: number;
  date: string;
  placeId: string;
  arrive: string;
  leave: string;
  reason: ReportReason;
  note: string | null;
  /** The run that built the schedule, or null. Its log is on /ops. */
  runId: string | null;
  planRevision: number;
  createdAt: string;
}

export interface NewStopReport {
  dayIndex: number;
  stopIndex: number;
  reason: ReportReason;
  note?: string;
}

export function reportStop(planId: string, report: NewStopReport): Promise<StopReport> {
  const note = report.note?.trim() ?? '';
  return apiRequest<StopReport>(`/v1/plans/${encodeURIComponent(planId)}/reports`, {
    method: 'POST',
    body: {
      dayIndex: report.dayIndex,
      stopIndex: report.stopIndex,
      reason: report.reason,
      ...(note === '' ? {} : { note }),
    },
  });
}

export async function listPlanReports(planId: string, signal?: AbortSignal): Promise<StopReport[]> {
  const page = await apiRequest<{ items: StopReport[] }>(
    `/v1/plans/${encodeURIComponent(planId)}/reports`,
    signal === undefined ? {} : { signal },
  );
  return page.items;
}

/** Admin only: the reports of all plans, newest first. */
export async function listAllReports(limit: number, signal?: AbortSignal): Promise<StopReport[]> {
  const page = await apiRequest<{ items: StopReport[] }>(
    `/v1/ops/reports?limit=${String(limit)}`,
    signal === undefined ? {} : { signal },
  );
  return page.items;
}
