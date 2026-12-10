package com.example.service;

import com.example.mapper.OrderMapper;

/** Calls the mapper method that reads from the fixture table. */
public class OrderService {

  private final OrderMapper orderMapper = null;

  public Order find(long id) {
    return orderMapper.selectById(id);
  }

  /** Same name, different argument count: a separate call-graph node. */
  public Order find(long id, String code) {
    return orderMapper.selectById(id);
  }
}
