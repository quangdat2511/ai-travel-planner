import { apiRequest } from './client.js';

export interface GroupMember {
  userId: string;
  displayName: string;
  spendingCapVnd: number | null;
  isOwner: boolean;
}

export interface Group {
  id: string;
  name: string;
  budgetVnd: number | null;
  ownerId: string;
  members: GroupMember[];
  createdAt: string;
}

export interface GroupInvite {
  token: string;
  groupId: string;
  expiresAt: string;
}

export async function listGroups(signal?: AbortSignal): Promise<Group[]> {
  const res = await apiRequest<{ items: Group[] }>(
    '/v1/groups',
    signal === undefined ? {} : { signal },
  );
  return res.items;
}

export async function createGroup(input: {
  name: string;
  budgetVnd?: number | null;
}): Promise<Group> {
  const body: Record<string, unknown> = { name: input.name };
  if (input.budgetVnd !== undefined) {
    body.budgetVnd = input.budgetVnd;
  }
  return apiRequest<Group>('/v1/groups', { method: 'POST', body });
}

export async function getGroup(groupId: string, signal?: AbortSignal): Promise<Group> {
  return apiRequest<Group>(
    `/v1/groups/${encodeURIComponent(groupId)}`,
    signal === undefined ? {} : { signal },
  );
}

export async function updateGroup(
  groupId: string,
  input: { name?: string; budgetVnd?: number | null },
): Promise<Group> {
  const body: Record<string, unknown> = {};
  if (input.name !== undefined) body.name = input.name;
  if (input.budgetVnd !== undefined) body.budgetVnd = input.budgetVnd;
  return apiRequest<Group>(`/v1/groups/${encodeURIComponent(groupId)}`, {
    method: 'PATCH',
    body,
  });
}

export async function createInvite(groupId: string): Promise<GroupInvite> {
  return apiRequest<GroupInvite>(`/v1/groups/${encodeURIComponent(groupId)}/invites`, {
    method: 'POST',
  });
}

export async function acceptInvite(token: string): Promise<Group> {
  return apiRequest<Group>(`/v1/invites/${encodeURIComponent(token)}/accept`, {
    method: 'POST',
  });
}

export async function setSpendingCap(
  groupId: string,
  userId: string,
  spendingCapVnd: number | null,
): Promise<GroupMember> {
  return apiRequest<GroupMember>(
    `/v1/groups/${encodeURIComponent(groupId)}/members/${encodeURIComponent(userId)}/spending-cap`,
    {
      method: 'PUT',
      body: { spendingCapVnd },
    },
  );
}
