// atomic_current_chunk[0] is initialized to nth by the pinned CPU
// backend, before the barrier. Consume it only if the whole operation
// can be scheduled uniformly, with no per-expert dispatcher in flight.
if (ascend_row_size>=0 && ids->ne[1]>0 && ids->ne[1]<=7 && !ggml_is_numa()) {
    struct ascend_rows plan;
    const int total=ascend_plan_rows(&plan,ne01,ne00,n_as,matrix_row_counts,nth,ascend_row_size);
    if (total>0) {
        if (ith==0) atomic_fetch_add_explicit(&ascend_row_count,1,memory_order_relaxed);
        const void * values=(src1->type==vec_dot_type)?src1->data:params->wdata;
        const size_t row_bytes=ggml_row_size(vec_dot_type,ne10);
        atomic_int * counter=(atomic_int *)atomic_current_chunk;
        for (int job=ith;job<total;job=atomic_fetch_add_explicit(counter,1,memory_order_relaxed)) {
            const struct ascend_tile tile=ascend_row_job(&plan,job,(int)ne01);
            const int expert=tile.expert;
            ggml_compute_forward_mul_mat_id_one_chunk(
                dst,src0,src1,ids,expert,tile.begin,tile.end,0,matrix_row_counts[expert],
                (const char *)src0->data+expert*nb02,matrix_rows,row_bytes,src1_cont,values);
        }
        ggml_compute_forward_mul_mat_id_scale(params,dst);
        return;
    }
}
