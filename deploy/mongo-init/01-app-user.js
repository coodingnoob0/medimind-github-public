// Runs once, on the first start of an empty data volume. The app connects
// as this user (readWrite on the medimind database only), never as root.
db.getSiblingDB('medimind').createUser({
  user: 'medimind',
  pwd: process.env.MONGO_APP_PASSWORD,
  roles: [{ role: 'readWrite', db: 'medimind' }],
});
