function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing environment variable ${name}`);
  return value;
}

export const config = {
  port: Number(process.env.PORT ?? 8080),
  databaseUrl: required('DATABASE_URL'),
  // Shared secret each carrier signs its webhook bodies with.
  webhookSecret: required('WEBHOOK_SECRET'),
  // Reject webhook deliveries whose timestamp is older than this.
  webhookToleranceSeconds: Number(process.env.WEBHOOK_TOLERANCE_SECONDS ?? 300),
};
