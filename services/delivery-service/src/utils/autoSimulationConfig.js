const mongoose = require('mongoose');

const CACHE_TTL_MS = 3000;
let cachedAutoSim = {
  value: null,
  timestamp: 0
};

function clearAutoSimulationCache() {
  cachedAutoSim = { value: null, timestamp: 0 };
}

function getEnvDefaultAutoSim() {
  return String(process.env.ENABLE_DELIVERY_SIMULATION || '').toLowerCase() === 'true';
}

async function getAutoDeliverySimulation() {
  const now = Date.now();
  if (cachedAutoSim.value !== null && now - cachedAutoSim.timestamp < CACHE_TTL_MS) {
    return cachedAutoSim.value;
  }

  if (mongoose.connection && mongoose.connection.readyState === 1 && mongoose.connection.db) {
    try {
      const col = mongoose.connection.db.collection('system_configs');
      const doc = await col.findOne({ key: 'AUTO_DELIVERY_SIMULATION' });
      if (doc && doc.value !== undefined && doc.value !== null) {
        const enabled = Boolean(doc.value);
        cachedAutoSim = { value: enabled, timestamp: now };
        process.env.ENABLE_DELIVERY_SIMULATION = String(enabled);
        return enabled;
      }
    } catch {
      // Fallback sang bien moi truong neu DB loi
    }
  }

  const fallback = getEnvDefaultAutoSim();
  cachedAutoSim = { value: fallback, timestamp: now };
  return fallback;
}

async function setAutoDeliverySimulation(enabled) {
  const boolVal = Boolean(enabled);
  process.env.ENABLE_DELIVERY_SIMULATION = String(boolVal);
  cachedAutoSim = { value: boolVal, timestamp: Date.now() };

  if (mongoose.connection && mongoose.connection.readyState === 1 && mongoose.connection.db) {
    try {
      const col = mongoose.connection.db.collection('system_configs');
      await col.updateOne(
        { key: 'AUTO_DELIVERY_SIMULATION' },
        {
          $set: {
            key: 'AUTO_DELIVERY_SIMULATION',
            value: boolVal,
            updatedAt: new Date()
          }
        },
        { upsert: true }
      );
    } catch (err) {
      console.warn('[autoSimulationConfig] ⚠️ Không thể lưu trạng thái AUTO_DELIVERY_SIMULATION:', err.message);
    }
  }

  return boolVal;
}

module.exports = {
  getAutoDeliverySimulation,
  setAutoDeliverySimulation,
  clearAutoSimulationCache
};
