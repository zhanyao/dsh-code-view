package com.example.service;

import com.example.mapper.OrderMapper;

/** Calls the mapper method that reads from the fixture table. */
public class OrderService {

  private final OrderMapper orderMapper = null;

  public Order find(long id) {
    return orderMapper.selectById(id);
  }
}
