'use strict';

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
// Loại bỏ ký tự điều khiển ASCII (0x00-0x1F, 0x7F)
const CONTROL_CHARS_REGEX = /[\u0000-\u001F\u007F]/;

/**
 * Chuẩn hóa họ tên: trim hai đầu, gộp nhiều khoảng trắng liên tiếp thành 1 dấu cách.
 * Giữ nguyên đầy đủ dấu tiếng Việt.
 */
function normalizeFullName(value) {
  if (typeof value !== 'string') return '';
  return value.trim().replace(/\s+/g, ' ');
}

/**
 * Chuẩn hóa email: trim và chuyển chữ thường.
 * Không xóa dấu chấm hoặc phần +tag.
 */
function normalizeEmail(value) {
  if (typeof value !== 'string') return '';
  return value.trim().toLowerCase();
}

/**
 * Chuẩn hóa MSSV: trim và chuyển chữ hoa, giữ nguyên số 0 ở đầu.
 */
function normalizeStudentId(value) {
  if (typeof value !== 'string') return '';
  return value.trim().toUpperCase();
}

/**
 * Kiểm tra và chuẩn hóa thông tin định danh người bình chọn (dùng cho cả bước kiểm tra và bước gửi phiếu).
 */
function validateIdentityFields(body, validationConfig) {
  const fieldErrors = {};

  const fullName = normalizeFullName(body.fullName);
  if (!fullName) {
    fieldErrors.fullName = 'Vui lòng nhập họ và tên.';
  } else if (CONTROL_CHARS_REGEX.test(fullName)) {
    fieldErrors.fullName = 'Họ và tên chứa ký tự không hợp lệ.';
  } else if (
    fullName.length < validationConfig.fullNameMinLength ||
    fullName.length > validationConfig.fullNameMaxLength
  ) {
    fieldErrors.fullName = `Họ và tên phải từ ${validationConfig.fullNameMinLength} đến ${validationConfig.fullNameMaxLength} ký tự.`;
  }

  const email = normalizeEmail(body.email);
  if (!email) {
    fieldErrors.email = 'Vui lòng nhập địa chỉ email.';
  } else if (CONTROL_CHARS_REGEX.test(email) || email.length > validationConfig.emailMaxLength) {
    fieldErrors.email = `Email không hợp lệ (tối đa ${validationConfig.emailMaxLength} ký tự).`;
  } else if (!EMAIL_REGEX.test(email)) {
    fieldErrors.email = 'Định dạng email không hợp lệ.';
  } else if (
    Array.isArray(validationConfig.allowedEmailDomains) &&
    validationConfig.allowedEmailDomains.length > 0
  ) {
    const domain = email.split('@')[1];
    const allowed = validationConfig.allowedEmailDomains.map((d) => d.toLowerCase());
    if (!allowed.includes(domain)) {
      fieldErrors.email = `Email phải thuộc tên miền được phép (${allowed.join(', ')}).`;
    }
  }

  const studentId = normalizeStudentId(body.studentId);
  if (!studentId) {
    fieldErrors.studentId = 'Vui lòng nhập mã số sinh viên (MSSV).';
  } else if (CONTROL_CHARS_REGEX.test(studentId) || !validationConfig.studentIdRegex.test(studentId)) {
    fieldErrors.studentId = validationConfig.studentIdHint;
  }

  return { fullName, email, studentId, fieldErrors };
}

/**
 * Kiểm tra payload bước 1 (chỉ gồm fullName, email, studentId).
 */
function validateIdentityPayload(body, validationConfig) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { ok: false, message: 'Dữ liệu gửi lên không hợp lệ.', fieldErrors: {} };
  }

  const allowedKeys = new Set(['fullName', 'email', 'studentId']);
  const unknownKeys = Object.keys(body).filter((key) => !allowedKeys.has(key));
  if (unknownKeys.length > 0) {
    return { ok: false, message: 'Dữ liệu chứa trường không được hỗ trợ.', fieldErrors: {} };
  }

  const { fullName, email, studentId, fieldErrors } = validateIdentityFields(body, validationConfig);
  if (Object.keys(fieldErrors).length > 0) {
    return {
      ok: false,
      message: Object.values(fieldErrors)[0] || 'Thông tin chưa hợp lệ. Vui lòng kiểm tra lại.',
      fieldErrors,
    };
  }

  return { ok: true, data: { fullName, email, studentId } };
}

/**
 * Kiểm tra và chuẩn hóa payload gửi phiếu từ người dùng.
 * Chỉ chấp nhận các trường dự kiến: fullName, email, studentId, groupId.
 */
function validateVotePayload(body, validationConfig) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return {
      ok: false,
      message: 'Dữ liệu gửi lên không hợp lệ.',
      fieldErrors: {},
    };
  }

  const allowedKeys = new Set(['fullName', 'email', 'studentId', 'groupId']);
  const unknownKeys = Object.keys(body).filter((key) => !allowedKeys.has(key));
  if (unknownKeys.length > 0) {
    return {
      ok: false,
      message: 'Dữ liệu chứa trường không được hỗ trợ.',
      fieldErrors: {},
    };
  }

  const { fullName, email, studentId, fieldErrors } = validateIdentityFields(body, validationConfig);

  const rawGroupId = body.groupId;
  const groupId =
    typeof rawGroupId === 'number'
      ? rawGroupId
      : typeof rawGroupId === 'string' && /^\d+$/.test(rawGroupId.trim())
        ? Number.parseInt(rawGroupId.trim(), 10)
        : Number.NaN;

  if (!Number.isInteger(groupId) || groupId <= 0) {
    fieldErrors.groupId = 'Vui lòng chọn một nhóm hợp lệ.';
  }

  if (Object.keys(fieldErrors).length > 0) {
    const firstError = Object.values(fieldErrors)[0];
    return {
      ok: false,
      message: firstError || 'Thông tin chưa hợp lệ. Vui lòng kiểm tra lại.',
      fieldErrors,
    };
  }

  return {
    ok: true,
    data: {
      fullName,
      email,
      studentId,
      groupId,
    },
  };
}

module.exports = {
  normalizeFullName,
  normalizeEmail,
  normalizeStudentId,
  validateIdentityPayload,
  validateVotePayload,
};
