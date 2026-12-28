export const PROBLEM_TYPE_BASE = 'https://ai-travel-planner.example/problems/';

export const PROBLEM_TYPES = {
  validation: `${PROBLEM_TYPE_BASE}validation`,
  invalidCursor: `${PROBLEM_TYPE_BASE}invalid-cursor`,
  unauthenticated: `${PROBLEM_TYPE_BASE}unauthenticated`,
  invalidCredentials: `${PROBLEM_TYPE_BASE}invalid-credentials`,
  invalidCurrentPassword: `${PROBLEM_TYPE_BASE}invalid-current-password`,
  invalidResetToken: `${PROBLEM_TYPE_BASE}invalid-reset-token`,
  passwordRecoveryUnavailable: `${PROBLEM_TYPE_BASE}password-recovery-unavailable`,
  emailTaken: `${PROBLEM_TYPE_BASE}email-taken`,
  forbidden: `${PROBLEM_TYPE_BASE}forbidden`,
  groupNotFound: `${PROBLEM_TYPE_BASE}group-not-found`,
  inviteNotFound: `${PROBLEM_TYPE_BASE}invite-not-found`,
  notFound: `${PROBLEM_TYPE_BASE}not-found`,
  methodNotAllowed: `${PROBLEM_TYPE_BASE}method-not-allowed`,
  internal: `${PROBLEM_TYPE_BASE}internal`,
  tripNotFound: `${PROBLEM_TYPE_BASE}trip-not-found`,
  planNotFound: `${PROBLEM_TYPE_BASE}plan-not-found`,
  invalidPlanState: `${PROBLEM_TYPE_BASE}invalid-plan-state`,
  invalidPostState: `${PROBLEM_TYPE_BASE}invalid-post-state`,
  planInvalid: `${PROBLEM_TYPE_BASE}plan-invalid`,
  editConflict: `${PROBLEM_TYPE_BASE}edit-conflict`,
  checkInRequired: `${PROBLEM_TYPE_BASE}check-in-required`,
  rateLimited: `${PROBLEM_TYPE_BASE}rate-limited`,
  modelUnavailable: `${PROBLEM_TYPE_BASE}model-unavailable`,
} as const;

export type KnownProblemKind = keyof typeof PROBLEM_TYPES;
export type ProblemKind = KnownProblemKind | 'unknown';

export interface ParameterError {
  parameter: string;
  detail: string;
}

export interface ProblemDetails {
  type: string;
  title: string;
  status: number;
  detail: string;
  errors?: ParameterError[];
  /** `edit-conflict` only: the plan as it is now on the server. */
  currentPlan?: unknown;
}

const KIND_BY_TYPE = new Map<string, KnownProblemKind>(
  (Object.entries(PROBLEM_TYPES) as [KnownProblemKind, string][]).map(([kind, uri]) => [uri, kind]),
);

/** Classifies a RFC 9457 problem solely by its `type` URI, never by `title` or `detail`. */
export function classifyProblemType(typeUri: string): ProblemKind {
  return KIND_BY_TYPE.get(typeUri) ?? 'unknown';
}

function isParameterError(value: unknown): value is ParameterError {
  if (typeof value !== 'object' || value === null) return false;
  const record = value as Record<string, unknown>;
  return typeof record.parameter === 'string' && typeof record.detail === 'string';
}

export function isProblemDetails(value: unknown): value is ProblemDetails {
  if (typeof value !== 'object' || value === null) return false;
  const record = value as Record<string, unknown>;
  if (
    typeof record.type !== 'string' ||
    typeof record.title !== 'string' ||
    typeof record.status !== 'number' ||
    !Number.isInteger(record.status) ||
    typeof record.detail !== 'string'
  ) {
    return false;
  }
  if (record.errors !== undefined) {
    if (!Array.isArray(record.errors) || !record.errors.every(isParameterError)) {
      return false;
    }
  }
  return true;
}

export class ApiProblemError extends Error {
  readonly problem: ProblemDetails;
  readonly kind: ProblemKind;
  readonly status: number;

  constructor(problem: ProblemDetails) {
    super(problem.detail);
    this.name = 'ApiProblemError';
    this.problem = problem;
    this.kind = classifyProblemType(problem.type);
    this.status = problem.status;
  }

  getFieldErrors(): Record<string, string[]> {
    const grouped: Record<string, string[]> = {};
    for (const entry of this.problem.errors ?? []) {
      const existing = grouped[entry.parameter];
      if (existing === undefined) {
        grouped[entry.parameter] = [entry.detail];
      } else {
        existing.push(entry.detail);
      }
    }
    return grouped;
  }
}

export class ApiTransportError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = 'ApiTransportError';
    this.status = status;
  }
}

export interface DescribedError {
  kind: ProblemKind | 'transport';
  title: string;
  detail: string;
  fieldErrors: Record<string, string[]>;
  problemType?: string;
}

const PROBLEM_MESSAGES: Readonly<Record<KnownProblemKind, { title: string; detail: string }>> = {
  validation: {
    title: 'Dữ liệu không hợp lệ',
    detail: 'Vui lòng kiểm tra lại các trường thông tin bên dưới.',
  },
  invalidCursor: {
    title: 'Trang dữ liệu đã hết hạn',
    detail: 'Con trỏ phân trang không còn hợp lệ. Đã tải lại từ trang đầu.',
  },
  unauthenticated: {
    title: 'Cần đăng nhập',
    detail: 'Phiên đăng nhập đã hết hạn hoặc bạn chưa đăng nhập.',
  },
  invalidCredentials: {
    title: 'Sai email hoặc mật khẩu',
    detail: 'Email hoặc mật khẩu không đúng. Vui lòng thử lại.',
  },
  invalidCurrentPassword: {
    title: 'Sai mật khẩu hiện tại',
    detail: 'Kiểm tra mật khẩu hiện tại và thử lại.',
  },
  invalidResetToken: {
    title: 'Liên kết đặt lại không hợp lệ',
    detail: 'Hãy yêu cầu một liên kết mới để đặt lại mật khẩu.',
  },
  passwordRecoveryUnavailable: {
    title: 'Chưa thể gửi email đặt lại mật khẩu',
    detail: 'Vui lòng thử lại sau.',
  },
  emailTaken: {
    title: 'Email đã được sử dụng',
    detail: 'Đã có tài khoản dùng email này. Hãy đăng nhập hoặc dùng email khác.',
  },
  forbidden: {
    title: 'Không có quyền thực hiện',
    detail: 'Bạn không được phép thực hiện thao tác này.',
  },
  groupNotFound: {
    title: 'Không tìm thấy nhóm',
    detail: 'Nhóm không tồn tại hoặc bạn không phải thành viên của nhóm.',
  },
  inviteNotFound: {
    title: 'Lời mời không hợp lệ',
    detail: 'Liên kết mời không tồn tại hoặc đã hết hạn.',
  },
  notFound: {
    title: 'Không tìm thấy',
    detail: 'Nội dung bạn yêu cầu không tồn tại.',
  },
  methodNotAllowed: {
    title: 'Phương thức không được hỗ trợ',
    detail: 'Yêu cầu gửi sai phương thức tới máy chủ.',
  },
  internal: {
    title: 'Lỗi máy chủ',
    detail: 'Hệ thống đang gặp sự cố. Vui lòng thử lại sau.',
  },
  tripNotFound: {
    title: 'Không tìm thấy chuyến đi',
    detail: 'Chuyến đi không tồn tại hoặc bạn không có quyền truy cập.',
  },
  planNotFound: {
    title: 'Không tìm thấy lịch trình',
    detail: 'Lịch trình không tồn tại hoặc bạn không có quyền truy cập.',
  },
  invalidPlanState: {
    title: 'Trạng thái lịch trình không hợp lệ',
    detail: 'Không thể thực hiện thao tác này ở trạng thái hiện tại của lịch trình.',
  },
  invalidPostState: {
    title: 'Trạng thái bài đăng không hợp lệ',
    detail: 'Chỉ bài quảng cáo của doanh nghiệp mới cần duyệt hoặc từ chối.',
  },
  planInvalid: {
    title: 'Lịch trình vi phạm quy tắc',
    detail: 'Lịch trình không đáp ứng các ràng buộc về giờ mở cửa, di chuyển hoặc ngân sách.',
  },
  editConflict: {
    title: 'Lịch trình vừa được người khác sửa',
    detail: 'Một thành viên khác đã lưu thay đổi trước bạn. Thay đổi của bạn chưa được lưu.',
  },
  checkInRequired: {
    title: 'Cần check-in trước khi đánh giá',
    detail: 'Bạn phải check-in tại địa điểm này trước khi gửi đánh giá.',
  },
  rateLimited: {
    title: 'Đã đạt giới hạn lập kế hoạch hôm nay',
    detail: 'Bạn đã tạo tối đa số kế hoạch cho phép trong ngày. Vui lòng thử lại vào ngày mai.',
  },
  modelUnavailable: {
    title: 'Mô hình AI tạm thời gián đoạn',
    detail:
      'Dịch vụ AI hiện chưa phản hồi sau nhiều lần thử lại. Vui lòng thử lại sau hoặc dùng chế độ lập lịch thủ công.',
  },
};

/** Maps an API error strictly by its RFC 9457 `type` URI (never by `title` or `detail`). */
export function describeApiError(error: unknown): DescribedError {
  if (error instanceof ApiProblemError) {
    const mapped = error.kind === 'unknown' ? null : PROBLEM_MESSAGES[error.kind];
    return {
      kind: error.kind,
      title: mapped?.title ?? 'Lỗi từ máy chủ',
      detail: mapped?.detail ?? error.problem.detail,
      fieldErrors: error.getFieldErrors(),
      problemType: error.problem.type,
    };
  }
  if (error instanceof ApiTransportError) {
    return {
      kind: 'transport',
      title: `Lỗi kết nối (${error.status})`,
      detail: 'Không thể đọc phản hồi hợp lệ từ máy chủ.',
      fieldErrors: {},
    };
  }
  return {
    kind: 'unknown',
    title: 'Không thể kết nối',
    detail: error instanceof Error ? error.message : 'Đã xảy ra lỗi không xác định.',
    fieldErrors: {},
  };
}
