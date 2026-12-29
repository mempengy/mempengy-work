// Loaded into the server under test (`NODE_OPTIONS=--require`): the names in TEST_HOSTS ("name=address,…") lead to the test's stand-ins.
const dns = require('node:dns');
const { syncBuiltinESMExports } = require('node:module');

const hosts = new Map((process.env.TEST_HOSTS ?? '').split(',').map((entry) => entry.split('=')));
const lookup = dns.promises.lookup;
dns.promises.lookup = async (hostname, options) => {
  const address = hosts.get(hostname);
  if (!address) {
    return lookup(hostname, options);
  }

  return options?.all ? [{ address, family: 4 }] : { address, family: 4 };
};

syncBuiltinESMExports();
