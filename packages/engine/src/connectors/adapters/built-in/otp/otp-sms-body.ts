export const OTP_SMS_BODY_PREFIX = 'Your verification code is';

/** The text every SMS provider sends, so a code reads the same whichever provider delivered it. */
export const otpSmsBody = (code: string): string => `${OTP_SMS_BODY_PREFIX} ${code}.`;
