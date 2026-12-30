function mockDevice(id, serviceUuid) {
  const listeners = [];
  const device = {
    id,
    name: id,
    localName: id,
    isConnected: async () => true,
    connect: async () => device,
    discoverAllServicesAndCharacteristics: async () => {},
    services: async () => [{ uuid: serviceUuid }],
    characteristicsForService: async () => [
      {
        uuid: serviceUuid.includes('1826')
          ? '00002ad1-0000-1000-8000-00805f9b34fb'
          : '00002a37-0000-1000-8000-00805f9b34fb',
        isReadable: false,
        isWritableWithResponse: false,
        isWritableWithoutResponse: false,
        isNotifiable: true,
        isIndicatable: false,
      },
    ],
    monitorCharacteristicForService: (_service, _char, listener) => {
      listeners.push(listener);
      return { remove() {} };
    },
    cancelConnection: async () => {},
    onDisconnected: (handler) => {
      device._disconnect = handler;
      return { remove() {} };
    },
    drop() {
      device._disconnect?.();
    },
    emit(value) {
      for (const listener of listeners) listener(null, { value, uuid: 'x', serviceUUID: serviceUuid });
    },
  };
  return device;
}

const mockDevices = new Map();
let mockBleState = 'PoweredOn';
let mockHideCachedDevices = false;

jest.mock('react-native-ble-plx', () => {
  class BleManager {
    state = async () => mockBleState;
    startDeviceScan = (_uuids, _opts, listener) => {
      for (const device of mockDevices.values()) listener(null, device);
    };
    stopDeviceScan = () => {};
    connectToDevice = async (id) => mockDevices.get(id);
    devices = async (ids) =>
      mockHideCachedDevices ? [] : ids.map((id) => mockDevices.get(id)).filter(Boolean);
  }
  return { BleManager, State: { PoweredOn: 'PoweredOn' } };
});

global.__paddleergMockBle = {
  devices: mockDevices,
  mockDevice,
  setState: (state) => {
    mockBleState = state;
  },
  hideCachedDevices: (hide) => {
    mockHideCachedDevices = hide;
  },
};

jest.mock('expo-audio', () => ({
  createAudioPlayer: () => ({
    play: () => {},
    seekTo: async () => {},
    release: () => {},
  }),
  setAudioModeAsync: async () => {},
}));

jest.mock('@kingstinct/react-native-healthkit', () => ({
  isHealthDataAvailable: () => false,
  requestAuthorization: async () => false,
  queryQuantitySamples: async () => [],
  queryQuantitySamplesWithAnchor: async () => ({ samples: [], newAnchor: '' }),
  queryWorkoutSamples: async () => [],
}));
