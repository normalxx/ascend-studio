#include "expert-rows.h"
static int ascend_row_size=-1;
static atomic_int ascend_row_count=0;
void ascend_schedule_rows(int span);
unsigned ascend_completed_rows(void);

void ascend_schedule_rows(int span) {
    ascend_row_size=span;
}
unsigned ascend_completed_rows(void) {
    return (unsigned)atomic_load_explicit(&ascend_row_count,memory_order_relaxed);
}
