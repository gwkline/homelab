#define _POSIX_C_SOURCE 200809L
#include <errno.h>
#include <limits.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

static int exec_command(char **args) {
    const char *command = args[0];
    int status = 127;
    if (*command && strchr(command, '/')) {
        execv(command, args);
        status = errno == ENOENT || errno == ENOTDIR ? 127 : 126;
    } else if (*command) {
        const char *path = getenv("PATH");
        if (!path) path = "/bin:/usr/bin";
        do {
            size_t n = strcspn(path, ":");
            char candidate[n + strlen(command) + 2];
            if (n) {
                memcpy(candidate, path, n);
                candidate[n] = '/';
            }
            strcpy(candidate + (n ? n + 1 : 0), command);
            execv(candidate, args);
            if (errno != ENOENT && errno != ENOTDIR) status = 126;
            path += n;
        } while (*path++ == ':');
    }
    fputs("[work-resource-guard] command could not be started\n", stderr);
    return status;
}

static int hex_value(unsigned char digit) {
    if (digit >= '0' && digit <= '9') return digit - '0';
    if (digit >= 'a' && digit <= 'f') return digit - 'a' + 10;
    return -1;
}

static int exec_bytes(char **args) {
    char **output = args;
    char **input = args;
    while (*input) {
        const char *type = *input++;
        if (strcmp(type, "s") == 0 && *input) {
            *output++ = *input++;
        } else if (strcmp(type, "b") == 0 && *input) {
            size_t size = 1;
            for (char **chunk = input; *chunk && **chunk; chunk++) {
                size += strlen(*chunk) / 2;
            }
            char *decoded = malloc(size);
            if (!decoded) return 126;
            char *byte = decoded;
            while (*input && **input) {
                const char *hex = *input++;
                while (*hex) {
                    int high = hex_value(*hex++);
                    int low = hex_value(*hex);
                    if (high < 0 || low < 0 || !(high || low)) return 126;
                    *byte++ = (char)(high * 16 + low);
                    hex++;
                }
            }
            if (!*input) return 126;
            input++;
            *byte = '\0';
            *output++ = decoded;
        } else {
            return 126;
        }
    }
    *output = NULL;
    return *args ? exec_command(args) : 126;
}

int main(int argc, char **argv) {
    const char *name = strrchr(argv[0], '/');
    name = name ? name + 1 : argv[0];
    if (strcmp(name, "work-guard-exec") == 0 && argc > 1) return exec_command(argv + 1);
    if (strcmp(name, "work-guard-exec-bytes") == 0) return exec_bytes(argv + 1);

    const char *script = strcmp(name, "work-resource-guard") == 0 ? "guard.mjs" :
        strcmp(name, "install-work-build-shims") == 0 ? "install.mjs" : "shim.mjs";
    char path[PATH_MAX];
    ssize_t length = readlink("/proc/self/exe", path, sizeof(path) - 1);
    if (length < 0 || (size_t)length >= sizeof(path) - 1) return 75;
    path[length] = '\0';
    char *base = strrchr(path, '/') + 1;
    if ((size_t)(base - path) + strlen(script) >= sizeof(path)) return 75;
    strcpy(base, script);

    // Let the original command, not the guard's Node runtime, interpret NODE_OPTIONS.
    char options_key[64] = "";
    const char *options = getenv("NODE_OPTIONS");
    if (options) {
        unsigned int i = 0;
        do {
            snprintf(options_key, sizeof(options_key), "_WORK_GUARD_NODE_OPTIONS_%u", i++);
        } while (getenv(options_key));
        if (setenv(options_key, options, 0) < 0 || unsetenv("NODE_OPTIONS") < 0) return 75;
    }
    char *node_args[argc + 4];
    node_args[0] = "node";
    node_args[1] = path;
    node_args[2] = options_key;
    node_args[3] = (char *)name;
    memcpy(node_args + 4, argv + 1, (size_t)argc * sizeof(*argv));
    execv(NODE_BIN, node_args);
    fputs("[work-resource-guard] guard runtime could not be started\n", stderr);
    return 75;
}
