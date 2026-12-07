process.env.MAP2MEDIC_PROD = '1';
process.env.NODE_ENV = 'production';

await import('./server.ts');
