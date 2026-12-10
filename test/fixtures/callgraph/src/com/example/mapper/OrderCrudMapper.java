package com.example.mapper;

import com.example.model.Order;

/** MyBatis-Plus style mapper: no XML for CRUD, the entity comes from the generic argument. */
public interface OrderCrudMapper extends BaseMapper<Order> {

  /** Annotation SQL: its table must reach the same table index as XML statements. */
  @Select("SELECT * FROM t_order WHERE id = #{id}")
  Order selectById(Long id);
}
