// Loi nghiep vu: HTTP status + ma loi on dinh (app doc error.code). Khop bang ma loi trong API_HANDOFF_FRONTEND.
export class HttpError extends Error {
  constructor(status, code, message, extra = {}) {
    super(message ?? code);
    this.status = status;
    this.code = code;
    this.extra = extra;
  }
}

export const badRequest = (code = 'BAD_REQUEST', message = 'Yeu cau khong hop le.') => new HttpError(400, code, message);
export const unauthorized = (code = 'AUTH_UNAUTHORIZED', message = 'Can dang nhap.') => new HttpError(401, code, message);
export const forbidden = (message = 'Ban khong co quyen thao tac.') => new HttpError(403, 'ACCESS_DENIED', message);
export const notFound = (message = 'Khong tim thay tai nguyen.') => new HttpError(404, 'RESOURCE_NOT_FOUND', message);
export const conflict = (code, message) => new HttpError(409, code, message);
export const versionConflict = (message = 'Du lieu da duoc cap nhat o noi khac. Hay tai lai.') => conflict('VERSION_CONFLICT', message);
export const stateConflict = (message = 'Thao tac khong phu hop voi trang thai hien tai.') => conflict('RESOURCE_STATE_CONFLICT', message);
export const invalid = (message = 'Du lieu khong hop le.', fields) => new HttpError(422, 'VALIDATION_FAILED', message, fields ? { fields } : {});
