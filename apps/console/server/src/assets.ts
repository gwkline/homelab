const contentTypeOf = (file: string): string => {
  if (file.endsWith(".html")) {
    return "text/html";
  }
  if (file.endsWith(".js")) {
    return "text/javascript";
  }
  if (file.endsWith(".css")) {
    return "text/css";
  }
  if (file.endsWith(".svg")) {
    return "image/svg+xml";
  }
  if (file.endsWith(".woff2")) {
    return "font/woff2";
  }
  return "application/octet-stream";
};

export { contentTypeOf };
