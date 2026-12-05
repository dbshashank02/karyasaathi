'use strict';
let handleRequest;
let loadError = null;
try {
  handleRequest = require('../lib/server');
} catch (err) {
  loadError = err;
}

module.exports = async (req, res) => {
  if (loadError) {
    res.statusCode = 500;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.end(JSON.stringify({ error: 'Startup error: ' + loadError.message }));
    return;
  }
  return handleRequest(req, res);
};
