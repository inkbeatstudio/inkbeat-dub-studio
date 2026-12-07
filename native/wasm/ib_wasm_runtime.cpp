// Minimal freestanding runtime for the wasm32 build: first-fit free-list
// allocator with coalescing, plus mem* functions the compiler may emit.
#include <stddef.h>
#include <stdint.h>

extern "C" unsigned char __heap_base;

namespace {
struct Block { size_t size; Block* next; int free; int pad; };  // 16 bytes
Block* g_head = nullptr;
uintptr_t g_end = 0;
constexpr size_t kAlign = 16;
inline size_t alignUp(size_t n) { return (n + kAlign - 1) & ~(kAlign - 1); }

Block* grow(size_t need) {
  if (!g_end) g_end = alignUp((uintptr_t)&__heap_base);
  const uintptr_t memEnd = __builtin_wasm_memory_size(0) * 65536u;
  if (g_end + need > memEnd) {
    const size_t pages = (g_end + need - memEnd + 65535) / 65536;
    if (__builtin_wasm_memory_grow(0, pages) == (size_t)-1) return nullptr;
  }
  Block* b = (Block*)g_end;
  b->size = need - sizeof(Block); b->next = nullptr; b->free = 0;
  g_end += need;
  return b;
}
}  // namespace

extern "C" {
void* memset(void* d, int c, size_t n) { unsigned char* p = (unsigned char*)d; while (n--) *p++ = (unsigned char)c; return d; }
void* memcpy(void* d, const void* s, size_t n) { unsigned char* a = (unsigned char*)d; const unsigned char* b = (const unsigned char*)s; while (n--) *a++ = *b++; return d; }
void* memmove(void* d, const void* s, size_t n) {
  unsigned char* a = (unsigned char*)d; const unsigned char* b = (const unsigned char*)s;
  if (a < b) { while (n--) *a++ = *b++; } else { a += n; b += n; while (n--) *--a = *--b; }
  return d;
}

__attribute__((visibility("default"), used)) void* ib_malloc(size_t n) {
  n = alignUp(n ? n : 1);
  Block* prev = nullptr;
  for (Block* b = g_head; b; prev = b, b = b->next) {
    if (b->free && b->size >= n) {
      if (b->size >= n + sizeof(Block) + 64) {  // split
        Block* r = (Block*)((unsigned char*)(b + 1) + n);
        r->size = b->size - n - sizeof(Block); r->free = 1; r->next = b->next;
        b->size = n; b->next = r;
      }
      b->free = 0;
      memset(b + 1, 0, b->size);
      return b + 1;
    }
  }
  Block* b = grow(n + sizeof(Block));
  if (!b) return nullptr;
  if (prev) prev->next = b; else g_head = b;
  memset(b + 1, 0, b->size);  // fresh pages are zero, but be explicit
  return b + 1;
}

__attribute__((visibility("default"), used)) void ib_free(void* p) {
  if (!p) return;
  Block* b = (Block*)p - 1;
  b->free = 1;
  // Coalesce adjacent free blocks (list is address-ordered).
  for (Block* c = g_head; c; c = c->next) {
    while (c->free && c->next && c->next->free && (unsigned char*)(c + 1) + c->size == (unsigned char*)c->next) {
      c->size += sizeof(Block) + c->next->size;
      c->next = c->next->next;
    }
  }
}

__attribute__((visibility("default"), used)) size_t ib_heap_used() { return g_end ? g_end - (uintptr_t)&__heap_base : 0; }

// C++ ABI hooks needed by static locals / pure virtuals in freestanding mode.
int __cxa_guard_acquire(int64_t* g) { return !*(char*)g; }
void __cxa_guard_release(int64_t* g) { *(char*)g = 1; }
void __cxa_pure_virtual() { __builtin_trap(); }
}
