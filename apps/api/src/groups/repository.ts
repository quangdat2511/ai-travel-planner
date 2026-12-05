import { hashToken } from '../auth/sessions.js';
import type { SqlClient } from '../db/db.js';
import { compareCodePoints } from '../places/text.js';

// Groups, their members and their invite links (docs/contract/groups.md). A member is a user id
// only: the routes read the display name from the account. No email is stored here.

export interface GroupMember {
  userId: string;
  /** Whole dong. Only the member sets it (rule P1). */
  spendingCapVnd: number | null;
  joinedAt: Date;
}

export interface Group {
  id: string;
  name: string;
  budgetVnd: number | null;
  ownerId: string;
  createdAt: Date;
  /** The owner first, then the other members in the order of joining. */
  members: GroupMember[];
}

export interface NewGroup {
  id: string;
  name: string;
  budgetVnd: number | null;
  ownerId: string;
  createdAt: Date;
}

export interface GroupChanges {
  name?: string;
  budgetVnd?: number | null;
}

export interface Invite {
  groupId: string;
  expiresAt: Date;
}

export interface NewInvite extends Invite {
  createdBy: string;
}

export interface GroupRepository {
  /** The user ids of the members, or `null` when no group has this id. */
  memberIds(groupId: string): Promise<readonly string[] | null>;
  /** Makes the group. The owner is its first member, without a cap. */
  create(group: NewGroup): Promise<Group>;
  find(groupId: string): Promise<Group | null>;
  /** The groups of which the user is a member, the oldest first. */
  listForMember(userId: string): Promise<Group[]>;
  update(groupId: string, changes: GroupChanges): Promise<Group | null>;
  /** Adds the user once. A second call changes nothing. Null when no group has the id. */
  addMember(groupId: string, userId: string, joinedAt: Date): Promise<Group | null>;
  /** Null when the user is not a member of the group. */
  setSpendingCap(
    groupId: string,
    userId: string,
    spendingCapVnd: number | null,
  ): Promise<GroupMember | null>;
  /** Stores the SHA-256 of the token, never the token. */
  createInvite(token: string, invite: NewInvite): Promise<void>;
  findInvite(token: string): Promise<Invite | null>;
}

function copy(group: Group): Group {
  return { ...group, members: group.members.map((member) => ({ ...member })) };
}

export class InMemoryGroupRepository implements GroupRepository {
  readonly #groups = new Map<string, Group>();
  readonly #invites = new Map<string, Invite>();

  /** Fixture groups: the first member is the owner, and the members joined in this order. */
  constructor(groups: Record<string, readonly string[]> = {}) {
    for (const [id, memberIds] of Object.entries(groups)) {
      this.#groups.set(id, {
        id,
        name: id,
        budgetVnd: null,
        ownerId: memberIds[0] ?? '',
        createdAt: new Date(0),
        members: memberIds.map((userId, index) => ({
          userId,
          spendingCapVnd: null,
          joinedAt: new Date(index),
        })),
      });
    }
  }

  memberIds(groupId: string): Promise<readonly string[] | null> {
    const group = this.#groups.get(groupId);
    return Promise.resolve(group === undefined ? null : group.members.map((m) => m.userId));
  }

  create(input: NewGroup): Promise<Group> {
    const group: Group = {
      ...input,
      members: [{ userId: input.ownerId, spendingCapVnd: null, joinedAt: input.createdAt }],
    };
    this.#groups.set(group.id, group);
    return Promise.resolve(copy(group));
  }

  find(groupId: string): Promise<Group | null> {
    const group = this.#groups.get(groupId);
    return Promise.resolve(group === undefined ? null : copy(group));
  }

  listForMember(userId: string): Promise<Group[]> {
    const groups = [...this.#groups.values()]
      .filter((group) => group.members.some((member) => member.userId === userId))
      .sort(
        (a, b) => a.createdAt.getTime() - b.createdAt.getTime() || compareCodePoints(a.id, b.id),
      );
    return Promise.resolve(groups.map(copy));
  }

  update(groupId: string, changes: GroupChanges): Promise<Group | null> {
    const group = this.#groups.get(groupId);
    if (group === undefined) return Promise.resolve(null);
    if (changes.name !== undefined) group.name = changes.name;
    if (changes.budgetVnd !== undefined) group.budgetVnd = changes.budgetVnd;
    return Promise.resolve(copy(group));
  }

  addMember(groupId: string, userId: string, joinedAt: Date): Promise<Group | null> {
    const group = this.#groups.get(groupId);
    if (group === undefined) return Promise.resolve(null);
    // The owner is the first member from the start. Each new member goes to the end, so the
    // array keeps the order of joining even when two members join in the same millisecond.
    if (!group.members.some((member) => member.userId === userId)) {
      group.members.push({ userId, spendingCapVnd: null, joinedAt });
    }
    return Promise.resolve(copy(group));
  }

  setSpendingCap(
    groupId: string,
    userId: string,
    spendingCapVnd: number | null,
  ): Promise<GroupMember | null> {
    const member = this.#groups.get(groupId)?.members.find((item) => item.userId === userId);
    if (member === undefined) return Promise.resolve(null);
    member.spendingCapVnd = spendingCapVnd;
    return Promise.resolve({ ...member });
  }

  createInvite(token: string, invite: NewInvite): Promise<void> {
    this.#invites.set(hashToken(token), { groupId: invite.groupId, expiresAt: invite.expiresAt });
    return Promise.resolve();
  }

  findInvite(token: string): Promise<Invite | null> {
    const invite = this.#invites.get(hashToken(token));
    return Promise.resolve(invite === undefined ? null : { ...invite });
  }
}

interface GroupRow {
  id: string;
  name: string;
  budget_vnd: number | null;
  owner_id: string;
  created_at: Date;
}

interface MemberRow {
  user_id: string;
  spending_cap_vnd: number | null;
  joined_at: Date;
}

function toMember(row: MemberRow): GroupMember {
  return { userId: row.user_id, spendingCapVnd: row.spending_cap_vnd, joinedAt: row.joined_at };
}

export class PostgresGroupRepository implements GroupRepository {
  readonly #db: SqlClient;

  constructor(db: SqlClient) {
    this.#db = db;
  }

  /** The members in code point order of their ids. */
  async memberIds(groupId: string): Promise<readonly string[] | null> {
    const rows = await this.#db.query<{ user_id: string | null }>(
      `SELECT m.user_id
       FROM groups g LEFT JOIN group_members m ON m.group_id = g.id
       WHERE g.id = $1
       ORDER BY m.user_id COLLATE "C"`,
      [groupId],
    );
    if (rows.length === 0) return null;
    return rows.flatMap((row) => (row.user_id === null ? [] : [row.user_id]));
  }

  async create(input: NewGroup): Promise<Group> {
    // One statement, so the group never exists without its owner.
    await this.#db.query(
      `WITH made AS (
         INSERT INTO groups (id, name, budget_vnd, owner_id, created_at)
         VALUES ($1, $2, $3, $4, $5)
         RETURNING id, owner_id, created_at
       )
       INSERT INTO group_members (group_id, user_id, joined_at)
       SELECT id, owner_id, created_at FROM made`,
      [input.id, input.name, input.budgetVnd, input.ownerId, input.createdAt],
    );
    const group = await this.find(input.id);
    if (group === null) throw new Error(`Group ${input.id} was not stored.`);
    return group;
  }

  async find(groupId: string): Promise<Group | null> {
    const [row] = await this.#db.query<GroupRow>(
      'SELECT id, name, budget_vnd, owner_id, created_at FROM groups WHERE id = $1',
      [groupId],
    );
    if (row === undefined) return null;
    const members = await this.#db.query<MemberRow>(
      `SELECT user_id, spending_cap_vnd, joined_at FROM group_members
       WHERE group_id = $1
       ORDER BY user_id = $2 DESC, join_order`,
      [groupId, row.owner_id],
    );
    return {
      id: row.id,
      name: row.name,
      budgetVnd: row.budget_vnd,
      ownerId: row.owner_id,
      createdAt: row.created_at,
      members: members.map(toMember),
    };
  }

  async listForMember(userId: string): Promise<Group[]> {
    const rows = await this.#db.query<{ id: string }>(
      `SELECT g.id FROM groups g JOIN group_members m ON m.group_id = g.id
       WHERE m.user_id = $1
       ORDER BY g.created_at, g.id COLLATE "C"`,
      [userId],
    );
    const groups = await Promise.all(rows.map((row) => this.find(row.id)));
    return groups.filter((group) => group !== null);
  }

  async update(groupId: string, changes: GroupChanges): Promise<Group | null> {
    const params: unknown[] = [groupId];
    const sets: string[] = [];
    if (changes.name !== undefined) sets.push(`name = $${String(params.push(changes.name))}`);
    if (changes.budgetVnd !== undefined) {
      sets.push(`budget_vnd = $${String(params.push(changes.budgetVnd))}`);
    }
    if (sets.length > 0) {
      await this.#db.query(`UPDATE groups SET ${sets.join(', ')} WHERE id = $1`, params);
    }
    return this.find(groupId);
  }

  async addMember(groupId: string, userId: string, joinedAt: Date): Promise<Group | null> {
    await this.#db.query(
      `INSERT INTO group_members (group_id, user_id, joined_at)
       SELECT $1::text, $2::text, $3::timestamptz
       WHERE EXISTS (SELECT 1 FROM groups WHERE id = $1::text)
       ON CONFLICT DO NOTHING`,
      [groupId, userId, joinedAt],
    );
    return this.find(groupId);
  }

  async setSpendingCap(
    groupId: string,
    userId: string,
    spendingCapVnd: number | null,
  ): Promise<GroupMember | null> {
    const [row] = await this.#db.query<MemberRow>(
      `UPDATE group_members SET spending_cap_vnd = $3
       WHERE group_id = $1 AND user_id = $2
       RETURNING user_id, spending_cap_vnd, joined_at`,
      [groupId, userId, spendingCapVnd],
    );
    return row === undefined ? null : toMember(row);
  }

  async createInvite(token: string, invite: NewInvite): Promise<void> {
    await this.#db.query(
      `INSERT INTO group_invites (token_hash, group_id, created_by, expires_at)
       VALUES ($1, $2, $3, $4)`,
      [hashToken(token), invite.groupId, invite.createdBy, invite.expiresAt],
    );
  }

  async findInvite(token: string): Promise<Invite | null> {
    const [row] = await this.#db.query<{ group_id: string; expires_at: Date }>(
      'SELECT group_id, expires_at FROM group_invites WHERE token_hash = $1',
      [hashToken(token)],
    );
    return row === undefined ? null : { groupId: row.group_id, expiresAt: row.expires_at };
  }
}
