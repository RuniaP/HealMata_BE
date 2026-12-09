// Dinh dang response chuan cua backend: { success, data, message } / { success:false, error:{ code, message } }.
export const ok = (res, data, message = 'OK', status = 200) => res.status(status).json({ success: true, data, message });

export const fail = (res, status, code, message, extra = {}) =>
  res.status(status).json({ success: false, error: { code, message, ...(extra.fields ? { fields: extra.fields } : {}) } });
