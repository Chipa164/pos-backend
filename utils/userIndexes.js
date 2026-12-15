const User = require('../models/User');

async function ensureBusinessScopedUserEmailIndex(userModel = User) {
  let indexes;
  try {
    indexes = await userModel.collection.indexes();
  } catch (error) {
    if (error.code !== 26 && error.codeName !== 'NamespaceNotFound') throw error;
    await userModel.createIndexes();
    return;
  }

  const legacyIndexes = indexes.filter((index) =>
    index.unique &&
    Object.keys(index.key).length === 1 &&
    index.key.email === 1
  );

  for (const index of legacyIndexes) {
    try {
      await userModel.collection.dropIndex(index.name);
    } catch (error) {
      if (error.code !== 27 && error.codeName !== 'IndexNotFound') throw error;
    }
  }
  await userModel.createIndexes();
}

module.exports = { ensureBusinessScopedUserEmailIndex };
